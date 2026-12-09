from datetime import timedelta
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from jose import jwt

from app.models.user import User
from app.models.enums import UserRole
from app.auth.security import get_password_hash, verify_password
from app.auth.jwt import create_access_token
from app.database.config import settings


def test_argon2_password_hashing():
    """Verify password hashing with Argon2 via pwdlib."""
    raw_password = "SecurePassword2026!"
    hashed = get_password_hash(raw_password)

    # Argon2 hash format verification
    assert hashed != raw_password
    assert hashed.startswith("$argon2id$") or hashed.startswith("$argon2")

    # Correct password succeeds
    assert verify_password(raw_password, hashed) is True
    # Incorrect password fails
    assert verify_password("WrongPassword123!", hashed) is False


def test_user_registration_success(client: TestClient):
    """Verify standard user registration defaults to Student role."""
    payload = {
        "name": "Jane Student",
        "email": "jane.student@example.com",
        "password": "Password12345!"
    }
    response = client.post("/auth/register", json=payload)
    assert response.status_code == 201

    data = response.json()
    assert data["name"] == "Jane Student"
    assert data["email"] == "jane.student@example.com"
    assert data["role"] == "student"  # Public registration strictly defaults to student
    assert data["is_active"] is True
    assert "password_hash" not in data
    assert "password" not in data


def test_duplicate_email_registration_rejected(client: TestClient):
    """Verify that registering with an already existing email returns HTTP 400."""
    payload = {
        "name": "First User",
        "email": "duplicate@example.com",
        "password": "Password12345!"
    }
    res1 = client.post("/auth/register", json=payload)
    assert res1.status_code == 201

    # Second registration with same email
    res2 = client.post("/auth/register", json=payload)
    assert res2.status_code == 400
    assert "already registered" in res2.json()["detail"].lower()


def test_successful_login_and_jwt_issuance(client: TestClient, student_user: User):
    """Verify login with valid credentials issues a signed JWT access token."""
    response = client.post(
        "/auth/login",
        json={"email": student_user.email, "password": "StudentPassword123!"}
    )
    assert response.status_code == 200
    data = response.json()
    assert "access_token" in data
    assert data["token_type"] == "bearer"

    # Decode and verify JWT claims
    token = data["access_token"]
    decoded = jwt.decode(token, settings.JWT_SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])
    assert decoded["sub"] == student_user.email
    assert decoded["role"] == "student"
    assert "exp" in decoded


def test_failed_login_wrong_password(client: TestClient, student_user: User):
    """Verify login fails with HTTP 401 when password does not match."""
    response = client.post(
        "/auth/login",
        json={"email": student_user.email, "password": "WrongPassword!"}
    )
    assert response.status_code == 401
    assert "invalid" in response.json()["detail"].lower()


def test_failed_login_nonexistent_user(client: TestClient):
    """Verify login fails with HTTP 401 when email is not registered."""
    response = client.post(
        "/auth/login",
        json={"email": "nobody@example.com", "password": "SomePassword123!"}
    )
    assert response.status_code == 401


def test_inactive_user_login_rejected(client: TestClient, inactive_user: User):
    """Verify login is rejected for inactive user accounts."""
    response = client.post(
        "/auth/login",
        json={"email": inactive_user.email, "password": "InactivePassword123!"}
    )
    assert response.status_code in [400, 401]
    assert "inactive" in response.json()["detail"].lower()


def test_expired_jwt_token_rejection(client: TestClient, student_user: User):
    """Verify that presenting an expired JWT token returns HTTP 401."""
    # Create token that expired 10 minutes ago
    expired_token = create_access_token(
        data={"sub": student_user.email, "role": student_user.role.value},
        expires_delta=timedelta(minutes=-10)
    )

    response = client.get(
        "/auth/me",
        headers={"Authorization": f"Bearer {expired_token}"}
    )
    assert response.status_code == 401
    assert "expired" in response.json()["detail"].lower()


def test_current_user_me_endpoint_success(client: TestClient, student_user: User, student_token: str):
    """Verify GET /auth/me returns the profile of the authenticated user."""
    response = client.get(
        "/auth/me",
        headers={"Authorization": f"Bearer {student_token}"}
    )
    assert response.status_code == 200
    data = response.json()
    assert data["email"] == student_user.email
    assert data["name"] == student_user.name
    assert data["role"] == "student"


def test_current_user_me_missing_auth(client: TestClient):
    """Verify GET /auth/me returns HTTP 401 when no token is supplied."""
    response = client.get("/auth/me")
    assert response.status_code == 401


def test_current_user_me_invalid_token(client: TestClient):
    """Verify GET /auth/me returns HTTP 401 for a forged or malformed token."""
    response = client.get(
        "/auth/me",
        headers={"Authorization": "Bearer completely-invalid-malformed-token"}
    )
    assert response.status_code == 401


def test_privileged_user_provisioning(client: TestClient):
    """Verify provisioning an admin and examiner using the bootstrap secret."""
    # Valid admin provisioning
    admin_payload = {
        "name": "System Admin",
        "email": "sysadmin@platform.com",
        "password": "AdminSecurePassword123!",
        "role": "admin",
        "bootstrap_secret": settings.ADMIN_BOOTSTRAP_SECRET
    }
    res_admin = client.post("/auth/provision", json=admin_payload)
    assert res_admin.status_code == 201
    assert res_admin.json()["role"] == "admin"

    # Valid examiner provisioning
    examiner_payload = {
        "name": "Prof Examiner",
        "email": "prof.examiner@platform.com",
        "password": "ExaminerSecurePassword123!",
        "role": "examiner",
        "bootstrap_secret": settings.ADMIN_BOOTSTRAP_SECRET
    }
    res_examiner = client.post("/auth/provision", json=examiner_payload)
    assert res_examiner.status_code == 201
    assert res_examiner.json()["role"] == "examiner"

    # Invalid bootstrap secret rejected with 403
    invalid_payload = {
        "name": "Hacker Impersonator",
        "email": "hacker@platform.com",
        "password": "HackerPassword123!",
        "role": "admin",
        "bootstrap_secret": "wrong-secret-key"
    }
    res_invalid = client.post("/auth/provision", json=invalid_payload)
    assert res_invalid.status_code == 403


import pytest
from fastapi.testclient import TestClient

from app.models.user import User


class TestRoleBasedAccessControl:
    """Tests for role authorization across student, examiner, and admin endpoints."""

    def test_unauthenticated_requests_return_401(self, client: TestClient):
        """Verify that requests missing authentication headers return HTTP 401."""
        endpoints = [
            "/student/dashboard",
            "/examiner/dashboard",
            "/admin/dashboard",
        ]
        for ep in endpoints:
            response = client.get(ep)
            assert response.status_code == 401, f"Expected 401 for unauthenticated {ep}"

    def test_student_dashboard_access_permissions(
        self,
        client: TestClient,
        student_token: str,
        examiner_token: str,
        admin_token: str
    ):
        """Verify only Student role can access /student/dashboard."""
        # 1. Student access succeeds (200)
        res_student = client.get(
            "/student/dashboard",
            headers={"Authorization": f"Bearer {student_token}"}
        )
        assert res_student.status_code == 200
        data = res_student.json()
        assert data["role"] == "student"
        assert "Welcome to the Student Dashboard" in data["message"]

        # 2. Examiner access denied (403)
        res_examiner = client.get(
            "/student/dashboard",
            headers={"Authorization": f"Bearer {examiner_token}"}
        )
        assert res_examiner.status_code == 403

        # 3. Admin access denied (403)
        res_admin = client.get(
            "/student/dashboard",
            headers={"Authorization": f"Bearer {admin_token}"}
        )
        assert res_admin.status_code == 403

    def test_examiner_dashboard_access_permissions(
        self,
        client: TestClient,
        student_token: str,
        examiner_token: str,
        admin_token: str
    ):
        """Verify only Examiner role can access /examiner/dashboard."""
        # 1. Examiner access succeeds (200)
        res_examiner = client.get(
            "/examiner/dashboard",
            headers={"Authorization": f"Bearer {examiner_token}"}
        )
        assert res_examiner.status_code == 200
        data = res_examiner.json()
        assert data["role"] == "examiner"
        assert "Welcome to the Examiner Dashboard" in data["message"]

        # 2. Student access denied (403)
        res_student = client.get(
            "/examiner/dashboard",
            headers={"Authorization": f"Bearer {student_token}"}
        )
        assert res_student.status_code == 403

        # 3. Admin access denied (403)
        res_admin = client.get(
            "/examiner/dashboard",
            headers={"Authorization": f"Bearer {admin_token}"}
        )
        assert res_admin.status_code == 403

    def test_admin_dashboard_access_permissions(
        self,
        client: TestClient,
        student_token: str,
        examiner_token: str,
        admin_token: str
    ):
        """Verify only Admin role can access /admin/dashboard."""
        # 1. Admin access succeeds (200)
        res_admin = client.get(
            "/admin/dashboard",
            headers={"Authorization": f"Bearer {admin_token}"}
        )
        assert res_admin.status_code == 200
        data = res_admin.json()
        assert data["role"] == "admin"
        assert "Welcome to the Administrator Dashboard" in data["message"]

        # 2. Student access denied (403)
        res_student = client.get(
            "/admin/dashboard",
            headers={"Authorization": f"Bearer {student_token}"}
        )
        assert res_student.status_code == 403

        # 3. Examiner access denied (403)
        res_examiner = client.get(
            "/admin/dashboard",
            headers={"Authorization": f"Bearer {examiner_token}"}
        )
        assert res_examiner.status_code == 403


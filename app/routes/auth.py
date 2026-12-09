from typing import Any
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.user import User
from app.schemas.user import (
    UserCreate,
    UserLogin,
    UserResponse,
    UserProvisionRequest,
    Token,
)
from app.services.user_service import (
    register_user,
    authenticate_user,
    provision_privileged_user,
)
from app.auth.jwt import create_access_token
from app.auth.dependencies import get_current_active_user, require_admin

router = APIRouter(prefix="/auth", tags=["Authentication"])


@router.post("/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
def register(
    user_in: UserCreate,
    db: Session = Depends(get_db)
) -> Any:
    """
    Public registration endpoint.
    Strictly registers new users with role=Student.
    Public registration as admin or examiner is prohibited.
    """
    user = register_user(db, user_in)
    return user


@router.post("/login", response_model=Token)
async def login(
    request: Request,
    db: Session = Depends(get_db)
) -> Any:
    """
    Authenticate user and issue JWT token.
    Supports both JSON payload (email, password) and form-encoded data (username/email, password).
    """
    email = ""
    password = ""
    content_type = request.headers.get("content-type", "")

    if "application/json" in content_type:
        body = await request.json()
        email = body.get("email") or body.get("username", "")
        password = body.get("password", "")
    else:
        form = await request.form()
        email = form.get("username") or form.get("email", "")
        password = form.get("password", "")

    if not email or not password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email and password are required"
        )

    user = authenticate_user(db, str(email), str(password))
    access_token = create_access_token(
        data={"sub": user.email, "role": user.role.value, "user_id": user.id}
    )
    return {"access_token": access_token, "token_type": "bearer"}


@router.get("/me", response_model=UserResponse)
def get_me(
    current_user: User = Depends(get_current_active_user)
) -> Any:
    """Return the currently authenticated active user's profile."""
    return current_user


@router.post("/provision", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
def provision(
    request_data: UserProvisionRequest,
    db: Session = Depends(get_db)
) -> Any:
    """
    Secure provisioning endpoint for Administrators and Examiners.
    Requires a valid secret bootstrap key.
    """
    user = provision_privileged_user(db, request_data)
    return user


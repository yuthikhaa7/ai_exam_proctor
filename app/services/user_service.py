from sqlalchemy.orm import Session
from sqlalchemy import select
from fastapi import HTTPException, status

from app.models.user import User
from app.models.enums import UserRole
from app.schemas.user import UserCreate, UserProvisionRequest
from app.auth.security import get_password_hash, verify_password
from app.database.config import settings


def get_user_by_email(db: Session, email: str) -> User | None:
    """Find a user by email address."""
    stmt = select(User).where(User.email == email.lower().strip())
    return db.scalar(stmt)


def get_user_by_id(db: Session, user_id: int) -> User | None:
    """Find a user by primary key ID."""
    stmt = select(User).where(User.id == user_id)
    return db.scalar(stmt)


def register_user(db: Session, user_data: UserCreate) -> User:
    """
    Register a new user from public endpoint.
    Public registration always enforces role=STUDENT and rejects any attempt to elevate privileges.
    """
    clean_email = user_data.email.lower().strip()
    existing = get_user_by_email(db, clean_email)
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email already registered"
        )
    
    password_hash = get_password_hash(user_data.password)
    user = User(
        name=user_data.name.strip(),
        email=clean_email,
        password_hash=password_hash,
        role=UserRole.STUDENT,  # Public registration strictly defaults to Student
        is_active=True
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def authenticate_user(db: Session, email: str, password: str) -> User:
    """
    Authenticate user credentials.
    Rejects nonexistent users, bad passwords, and inactive accounts.
    """
    clean_email = email.lower().strip()
    user = get_user_by_email(db, clean_email)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    if not verify_password(password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Inactive user account"
        )
    
    return user


def provision_privileged_user(
    db: Session,
    request: UserProvisionRequest,
    current_admin: User | None = None
) -> User:
    """
    Provision an administrator or examiner.
    Requires either a valid admin bootstrap secret or an existing authenticated Admin.
    """
    is_valid_secret = (request.bootstrap_secret == settings.ADMIN_BOOTSTRAP_SECRET)
    is_admin_user = (current_admin is not None and current_admin.role == UserRole.ADMIN)

    if not (is_valid_secret or is_admin_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid bootstrap secret or insufficient permissions to provision privileged roles"
        )
    
    clean_email = request.email.lower().strip()
    existing = get_user_by_email(db, clean_email)
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email already registered"
        )
    
    password_hash = get_password_hash(request.password)
    user = User(
        name=request.name.strip(),
        email=clean_email,
        password_hash=password_hash,
        role=request.role,
        is_active=True
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


from typing import List, Callable, Optional, Tuple
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.database.session import get_db
from app.models.user import User
from app.models.enums import UserRole
from app.models.session import ExamSession
from app.auth.jwt import decode_access_token, decode_exam_session_token
from fastapi import Request

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login", auto_error=True)


def get_current_user(
    token: str = Depends(oauth2_scheme),
    db: Session = Depends(get_db)
) -> User:
    """Retrieve the authenticated user from the JWT bearer token."""
    payload = decode_access_token(token)
    email: str | None = payload.get("sub")
    if email is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    stmt = select(User).where(User.email == email)
    user = db.scalar(stmt)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def get_current_active_user(
    current_user: User = Depends(get_current_user)
) -> User:
    """Ensure the authenticated user account is active."""
    if not current_user.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Inactive user"
        )
    return current_user


class RoleChecker:
    """Dependency that verifies the current user possesses one of the allowed roles."""
    def __init__(self, allowed_roles: List[UserRole]):
        self.allowed_roles = allowed_roles

    def __call__(self, current_user: User = Depends(get_current_active_user)) -> User:
        if current_user.role not in self.allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Insufficient permissions: requires {', '.join([r.value for r in self.allowed_roles])}"
            )
        return current_user


# Role-specific dependency shortcuts
require_student = RoleChecker([UserRole.STUDENT])
require_examiner = RoleChecker([UserRole.EXAMINER])
require_admin = RoleChecker([UserRole.ADMIN])
require_examiner_or_admin = RoleChecker([UserRole.EXAMINER, UserRole.ADMIN])


def get_exam_session_context(
    request: Request,
    id: Optional[int] = None,
    exam_id: Optional[int] = None,
    db: Session = Depends(get_db)
) -> tuple[ExamSession, User]:
    """
    Extract and strictly validate exam session token for exam session operations.
    Verifies token signature, expiration, student identity, exam ID, and session ownership.
    """
    target_exam_id = id if id is not None else exam_id
    if target_exam_id is None and request.path_params:
        raw_id = request.path_params.get("exam_id") or request.path_params.get("id")
        if raw_id:
            target_exam_id = int(raw_id)

    token = None

    # 1. Check custom headers
    if "x-session-token" in request.headers:
        token = request.headers["x-session-token"]
    elif "x-exam-session-token" in request.headers:
        token = request.headers["x-exam-session-token"]

    # 2. Check Authorization header
    auth_header = request.headers.get("authorization")
    if auth_header and auth_header.startswith("Bearer "):
        bearer_token = auth_header.split(" ", 1)[1].strip()
        if token is None:
            token = bearer_token

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Exam session token is required for this operation",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # 3. Decode token
    payload = decode_exam_session_token(token)

    # 4. Verify exam_id claim matches URL parameter
    token_exam_id = payload.get("exam_id")
    if token_exam_id is None or (target_exam_id is not None and int(token_exam_id) != target_exam_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Exam session token is not valid for exam {target_exam_id} (token exam_id: {token_exam_id})"
        )

    # 5. Verify student
    student_id = payload.get("sub") or payload.get("student_id")
    if not student_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token: missing student subject claim",
            headers={"WWW-Authenticate": "Bearer"},
        )

    student = db.scalar(select(User).where(User.id == int(student_id)))
    if not student or not student.is_active or student.role != UserRole.STUDENT:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Student not found or inactive"
        )

    # 6. Verify session
    session_id = payload.get("session_id")
    if not session_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token: missing session_id claim",
            headers={"WWW-Authenticate": "Bearer"},
        )

    session = db.scalar(select(ExamSession).where(ExamSession.id == int(session_id)))
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Exam session not found"
        )

    if (target_exam_id is not None and session.exam_id != target_exam_id) or session.student_id != student.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: You are not authorized to access this examination session"
        )

    return session, student



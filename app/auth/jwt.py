from datetime import datetime, timedelta, timezone
from typing import Any, Dict
from jose import jwt, JWTError, ExpiredSignatureError
from fastapi import HTTPException, status
from app.database.config import settings


def create_access_token(data: Dict[str, Any], expires_delta: timedelta | None = None) -> str:
    """Generate a signed JWT access token with UTC expiration."""
    to_encode = data.copy()
    now_utc = datetime.now(timezone.utc)
    if expires_delta:
        expire = now_utc + expires_delta
    else:
        expire = now_utc + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    
    to_encode.update({"exp": expire, "iat": now_utc})
    encoded_jwt = jwt.encode(
        to_encode,
        settings.JWT_SECRET_KEY,
        algorithm=settings.JWT_ALGORITHM
    )
    return encoded_jwt


def decode_access_token(token: str) -> Dict[str, Any]:
    """Decode and validate a JWT access token."""
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET_KEY,
            algorithms=[settings.JWT_ALGORITHM]
        )
        return payload
    except ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token has expired",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except JWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )


def create_exam_session_token(
    student_id: int,
    exam_id: int,
    session_id: int,
    expires_at: datetime
) -> str:
    """
    Generate a secure, short-lived exam-session JWT containing:
    - sub: stable student ID
    - exam_id: Examination ID
    - session_id: Examination session ID
    - token_type: 'exam_session'
    - iat: Issued at timestamp (UTC)
    - exp: Expiration timestamp (UTC)
    """
    now_utc = datetime.now(timezone.utc)
    # Ensure expires_at has timezone
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    
    to_encode = {
        "sub": str(student_id),
        "student_id": int(student_id),
        "exam_id": int(exam_id),
        "session_id": int(session_id),
        "token_type": "exam_session",
        "iat": now_utc,
        "exp": expires_at,
    }
    return jwt.encode(
        to_encode,
        settings.JWT_SECRET_KEY,
        algorithm=settings.JWT_ALGORITHM
    )


def decode_exam_session_token(token: str) -> Dict[str, Any]:
    """Decode and validate an exam-session JWT token."""
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET_KEY,
            algorithms=[settings.JWT_ALGORITHM]
        )
        if payload.get("token_type") != "exam_session":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid token type: expected exam session token",
                headers={"WWW-Authenticate": "Bearer"},
            )
        return payload
    except ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Exam session token has expired",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except JWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate exam session credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )



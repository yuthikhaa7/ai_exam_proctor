import email_validator
from datetime import datetime
from pydantic import BaseModel, EmailStr, Field, ConfigDict
from app.models.enums import UserRole

# Disable deliverability check so DNS lookup is skipped (essential for isolated environments)
email_validator.CHECK_DELIVERABILITY = False


class UserBase(BaseModel):
    name: str = Field(..., min_length=2, max_length=100)
    email: EmailStr


class UserCreate(UserBase):
    password: str = Field(..., min_length=8, max_length=128, description="User password, minimum 8 characters")


class UserLogin(BaseModel):
    email: EmailStr
    password: str


class UserProvisionRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=100)
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=128)
    role: UserRole = Field(..., description="Role to assign: student, examiner, or admin")
    bootstrap_secret: str = Field(..., description="Secret authorization key for provisioning")


class UserResponse(UserBase):
    id: int
    role: UserRole
    is_active: bool
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"


class TokenPayload(BaseModel):
    sub: str | None = None
    role: str | None = None
    exp: int | None = None

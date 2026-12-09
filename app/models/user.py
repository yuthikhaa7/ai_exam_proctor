from datetime import datetime
from typing import List, TYPE_CHECKING
from sqlalchemy import String, Boolean, DateTime, Enum as SAEnum
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, utc_now
from app.models.enums import UserRole

if TYPE_CHECKING:
    from app.models.question import QuestionBank
    from app.models.exam import Exam
    from app.models.session import ExamSession, Result


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[UserRole] = mapped_column(
        SAEnum(UserRole, name="user_role_enum", values_callable=lambda x: [e.value for e in x]),
        default=UserRole.STUDENT,
        nullable=False,
        index=True
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    # Relationships
    created_questions: Mapped[List["QuestionBank"]] = relationship(
        "QuestionBank", back_populates="creator", cascade="all, delete-orphan"
    )
    created_exams: Mapped[List["Exam"]] = relationship(
        "Exam", back_populates="creator", cascade="all, delete-orphan"
    )
    exam_sessions: Mapped[List["ExamSession"]] = relationship(
        "ExamSession",
        back_populates="student",
        foreign_keys="[ExamSession.student_id]",
        cascade="all, delete-orphan",
    )
    evaluated_results: Mapped[List["Result"]] = relationship(
        "Result", back_populates="evaluator"
    )

    def __repr__(self) -> str:
        return f"<User(id={self.id}, email='{self.email}', role='{self.role}')>"


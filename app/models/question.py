from datetime import datetime
from typing import List, Optional, TYPE_CHECKING
from sqlalchemy import String, Text, Float, Boolean, DateTime, ForeignKey, Enum as SAEnum
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, utc_now
from app.models.enums import QuestionType, DifficultyLevel

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.exam import ExamQuestion
    from app.models.session import Answer, Result


class QuestionBank(Base):
    __tablename__ = "question_bank"

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    created_by: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    subject: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    question_text: Mapped[str] = mapped_column(Text, nullable=False)
    question_type: Mapped[QuestionType] = mapped_column(
        SAEnum(QuestionType, name="question_type_enum", values_callable=lambda x: [e.value for e in x]),
        nullable=False
    )
    difficulty: Mapped[DifficultyLevel] = mapped_column(
        SAEnum(DifficultyLevel, name="difficulty_level_enum", values_callable=lambda x: [e.value for e in x]),
        default=DifficultyLevel.MEDIUM,
        nullable=False
    )
    marks: Mapped[float] = mapped_column(Float, default=1.0, nullable=False)
    negative_marks: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    model_answer: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    # Relationships
    creator: Mapped["User"] = relationship("User", back_populates="created_questions")
    options: Mapped[List["Option"]] = relationship(
        "Option", back_populates="question", cascade="all, delete-orphan"
    )
    exam_questions: Mapped[List["ExamQuestion"]] = relationship(
        "ExamQuestion", back_populates="question", cascade="all, delete-orphan"
    )
    answers: Mapped[List["Answer"]] = relationship(
        "Answer", back_populates="question", cascade="all, delete-orphan"
    )
    results: Mapped[List["Result"]] = relationship(
        "Result", back_populates="question", cascade="all, delete-orphan"
    )

    def __repr__(self) -> str:
        return f"<QuestionBank(id={self.id}, subject='{self.subject}', type='{self.question_type}')>"


class Option(Base):
    __tablename__ = "options"

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    question_id: Mapped[int] = mapped_column(
        ForeignKey("question_bank.id", ondelete="CASCADE"), nullable=False, index=True
    )
    option_text: Mapped[str] = mapped_column(Text, nullable=False)
    is_correct: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    # Relationships
    question: Mapped["QuestionBank"] = relationship("QuestionBank", back_populates="options")

    def __repr__(self) -> str:
        return f"<Option(id={self.id}, question_id={self.question_id}, is_correct={self.is_correct})>"


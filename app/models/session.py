from datetime import datetime
from typing import List, Optional, Any, Dict, TYPE_CHECKING
from sqlalchemy import String, Integer, Float, Text, DateTime, ForeignKey, JSON, UniqueConstraint, Boolean, Enum as SAEnum
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, utc_now
from app.models.enums import ExamSessionStatus, ProctorEventType

if TYPE_CHECKING:
    from app.models.user import User
    from app.models.question import QuestionBank
    from app.models.exam import Exam


class ExamSession(Base):
    __tablename__ = "exam_sessions"
    __table_args__ = (
        UniqueConstraint("exam_id", "student_id", name="uq_exam_student_session"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    exam_id: Mapped[int] = mapped_column(
        ForeignKey("exams.id", ondelete="CASCADE"), nullable=False, index=True
    )
    student_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    start_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    end_time: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    submitted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    submission_status: Mapped[str] = mapped_column(String(50), default="not_submitted", nullable=False)
    total_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    suspicion_score: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    proctor_warning_counts: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    termination_reason: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    terminated_activity: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    consent_accepted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    precheck_metadata: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    proctor_review_status: Mapped[str] = mapped_column(String(50), default="pending_review", nullable=False)
    proctor_review_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    proctor_reviewed_by: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    proctor_reviewed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[ExamSessionStatus] = mapped_column(
        SAEnum(ExamSessionStatus, name="exam_session_status_enum", values_callable=lambda x: [e.value for e in x]),
        default=ExamSessionStatus.IN_PROGRESS,
        nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False)

    @property
    def started_at(self) -> datetime:
        return self.start_time

    @started_at.setter
    def started_at(self, value: datetime) -> None:
        self.start_time = value

    # Relationships
    exam: Mapped["Exam"] = relationship("Exam", back_populates="sessions")
    student: Mapped["User"] = relationship(
        "User", back_populates="exam_sessions", foreign_keys=[student_id]
    )
    proctor_reviewer: Mapped[Optional["User"]] = relationship(
        "User", foreign_keys=[proctor_reviewed_by]
    )
    answers: Mapped[List["Answer"]] = relationship(
        "Answer", back_populates="session", cascade="all, delete-orphan"
    )
    results: Mapped[List["Result"]] = relationship(
        "Result", back_populates="session", cascade="all, delete-orphan"
    )
    proctor_events: Mapped[List["ProctorEvent"]] = relationship(
        "ProctorEvent", back_populates="session", cascade="all, delete-orphan"
    )
    session_questions: Mapped[List["SessionQuestion"]] = relationship(
        "SessionQuestion", back_populates="session", cascade="all, delete-orphan", order_by="SessionQuestion.sequence"
    )

    def __repr__(self) -> str:
        return f"<ExamSession(id={self.id}, exam_id={self.exam_id}, student_id={self.student_id}, status='{self.status}')>"


class Answer(Base):
    __tablename__ = "answers"
    __table_args__ = (
        UniqueConstraint("session_id", "question_id", name="uq_session_question_answer"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question_id: Mapped[int] = mapped_column(
        ForeignKey("question_bank.id", ondelete="CASCADE"), nullable=False, index=True
    )
    answer_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    selected_options: Mapped[Optional[Any]] = mapped_column(JSON, nullable=True)
    image_path: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    thumbnail_path: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    extracted_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    submitted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    # Relationships
    session: Mapped["ExamSession"] = relationship("ExamSession", back_populates="answers")
    question: Mapped["QuestionBank"] = relationship("QuestionBank", back_populates="answers")

    def __repr__(self) -> str:
        return f"<Answer(id={self.id}, session_id={self.session_id}, question_id={self.question_id})>"


class Result(Base):
    __tablename__ = "results"
    __table_args__ = (
        UniqueConstraint("session_id", "question_id", name="uq_session_question_result"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question_id: Mapped[int] = mapped_column(
        ForeignKey("question_bank.id", ondelete="CASCADE"), nullable=False, index=True
    )
    marks_awarded: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    feedback: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ai_suggested_marks: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    ai_feedback: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ai_justification: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ai_key_points_matched: Mapped[Optional[Any]] = mapped_column(JSON, nullable=True)
    ai_key_points_missed: Mapped[Optional[Any]] = mapped_column(JSON, nullable=True)
    ai_rubric_scores: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    rubric_scores: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    diagram_annotations: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    is_finalized: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    evaluated_by: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    evaluated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    # Relationships
    session: Mapped["ExamSession"] = relationship("ExamSession", back_populates="results")
    question: Mapped["QuestionBank"] = relationship("QuestionBank", back_populates="results")
    evaluator: Mapped[Optional["User"]] = relationship("User", back_populates="evaluated_results")

    def __repr__(self) -> str:
        return f"<Result(id={self.id}, session_id={self.session_id}, marks={self.marks_awarded})>"


class ProctorEvent(Base):
    __tablename__ = "proctor_events"

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    event_type: Mapped[ProctorEventType] = mapped_column(
        SAEnum(ProctorEventType, name="proctor_event_type_enum", values_callable=lambda x: [e.value for e in x]),
        nullable=False
    )
    suspicion_points: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False, index=True)
    event_metadata: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)

    # Relationships
    session: Mapped["ExamSession"] = relationship("ExamSession", back_populates="proctor_events")

    def __repr__(self) -> str:
        return f"<ProctorEvent(id={self.id}, session_id={self.session_id}, event='{self.event_type}', points={self.suspicion_points})>"


class SessionQuestion(Base):
    __tablename__ = "session_questions"
    __table_args__ = (
        UniqueConstraint("session_id", "question_id", name="uq_session_question"),
        UniqueConstraint("session_id", "sequence", name="uq_session_sequence"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question_id: Mapped[int] = mapped_column(
        ForeignKey("question_bank.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    time_spent_seconds: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    # Relationships
    session: Mapped["ExamSession"] = relationship("ExamSession", back_populates="session_questions")
    question: Mapped["QuestionBank"] = relationship("QuestionBank")

    def __repr__(self) -> str:
        return f"<SessionQuestion(session_id={self.session_id}, question_id={self.question_id}, seq={self.sequence})>"


class GradeAuditLog(Base):
    __tablename__ = "grade_audit_logs"

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    result_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("results.id", ondelete="SET NULL"), nullable=True, index=True
    )
    session_id: Mapped[int] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question_id: Mapped[int] = mapped_column(
        ForeignKey("question_bank.id", ondelete="CASCADE"), nullable=False, index=True
    )
    actor_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    action: Mapped[str] = mapped_column(String(50), nullable=False)
    old_marks: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    new_marks: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    old_feedback: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    new_feedback: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False, index=True)

    actor: Mapped[Optional["User"]] = relationship("User")

    def __repr__(self) -> str:
        return f"<GradeAuditLog(id={self.id}, session_id={self.session_id}, q={self.question_id}, action='{self.action}')>"


class ReevaluationRequest(Base):
    __tablename__ = "reevaluation_requests"

    id: Mapped[int] = mapped_column(primary_key=True, index=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey("exam_sessions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question_id: Mapped[int] = mapped_column(
        ForeignKey("question_bank.id", ondelete="CASCADE"), nullable=False, index=True
    )
    student_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(30), default="pending", nullable=False, index=True)
    resolution_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    resolved_by: Mapped[Optional[int]] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False, index=True)

    student: Mapped["User"] = relationship("User", foreign_keys=[student_id])
    resolver: Mapped[Optional["User"]] = relationship("User", foreign_keys=[resolved_by])
    question: Mapped["QuestionBank"] = relationship("QuestionBank")

    def __repr__(self) -> str:
        return f"<ReevaluationRequest(id={self.id}, session_id={self.session_id}, q={self.question_id}, status='{self.status}')>"



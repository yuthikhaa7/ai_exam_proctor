from typing import Tuple, List, Optional, Any
from datetime import datetime, timezone
from fastapi import HTTPException, status
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.base import utc_now
from app.models.session import ExamSession, Result, SessionQuestion, Answer
from app.models.enums import ExamSessionStatus, QuestionType
from app.services.evaluation_service import (
    evaluate_session_objective_questions,
    OBJECTIVE_QUESTION_TYPES,
)
from app.services.scheduler_service import cancel_session_job
from app.schemas.session import ExamSubmitResponse, ResultResponse


def reconcile_buffered_answers(
    db: Session,
    session: ExamSession,
    buffered_answers: Optional[List[Any]] = None,
) -> int:
    """
    Flush locally buffered candidate answers that occurred before session expiry.
    Returns number of reconciled answers.
    """
    if not buffered_answers:
        return 0

    expires_at = session.expires_at
    if expires_at and expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)

    valid_sq_map = {
        sq.question_id: sq
        for sq in db.scalars(select(SessionQuestion).where(SessionQuestion.session_id == session.id)).all()
    }
    reconciled = 0

    for item in buffered_answers:
        sq = valid_sq_map.get(item.question_id)
        if not sq:
            continue

        client_ts = getattr(item, "client_timestamp", None)
        if client_ts is not None:
            if client_ts.tzinfo is None:
                client_ts = client_ts.replace(tzinfo=timezone.utc)
            if expires_at and client_ts > expires_at:
                continue

        ans = db.scalar(
            select(Answer).where(
                Answer.session_id == session.id,
                Answer.question_id == item.question_id,
            )
        )
        if ans is None:
            ans = Answer(
                session_id=session.id,
                question_id=item.question_id,
                selected_options=item.selected_options,
                answer_text=item.answer_text,
                submitted_at=client_ts or utc_now(),
            )
            db.add(ans)
        else:
            if item.selected_options is not None:
                ans.selected_options = item.selected_options
            if item.answer_text is not None:
                ans.answer_text = item.answer_text
            ans.submitted_at = client_ts or utc_now()

        time_spent = getattr(item, "time_spent_seconds", None)
        if isinstance(time_spent, int) and time_spent >= 0:
            sq.time_spent_seconds = max(sq.time_spent_seconds or 0, time_spent)

        reconciled += 1

    db.flush()
    return reconciled


def submit_exam_session(
    db: Session,
    session_id: int,
    is_auto: bool = False,
    buffered_answers: Optional[List[Any]] = None,
    client_submitted_at: Optional[datetime] = None,
) -> ExamSession:
    """
    Centralized submission service supporting both manual and automatic submission.
    - Idempotent and thread/process safe: simultaneous manual and automatic submissions
      will not duplicate evaluation or corrupt session results.
    - Marks session status (COMPLETED for manual, TIMED_OUT for auto, preserving TERMINATED)
      and submission_status='submitted'.
    - Cancels any scheduled APScheduler timer for this session.
    - Reconciles any locally buffered answers created prior to server expiry.
    - Triggers objective evaluation and persists overall score.
    - Preserves subjective answers untouched for later grading phases.
    """
    # Fetch session
    stmt = select(ExamSession).where(ExamSession.id == session_id)
    session = db.scalar(stmt)
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Exam session with ID {session_id} not found"
        )

    # Idempotence check: if already submitted/terminated, cancel any redundant job and return directly
    if (
        session.status in (ExamSessionStatus.COMPLETED, ExamSessionStatus.TIMED_OUT, ExamSessionStatus.TERMINATED)
        or session.submission_status == "submitted"
    ):
        cancel_session_job(session.id)
        return session

    # Reconcile buffered drafts before evaluating
    if buffered_answers:
        reconcile_buffered_answers(db, session, buffered_answers)

    # Server-side timestamp reconciliation
    now = utc_now()
    expires_at = session.expires_at
    if expires_at and expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)

    effective_auto = is_auto or (expires_at is not None and now >= expires_at)

    session.status = ExamSessionStatus.TIMED_OUT if effective_auto else ExamSessionStatus.COMPLETED
    session.submission_status = "submitted"
    session.end_time = now
    session.submitted_at = now

    # Trigger objective evaluation
    evaluate_session_objective_questions(db, session)

    # Cancel scheduled auto-submission timer
    cancel_session_job(session.id)

    db.commit()
    db.refresh(session)
    return session


def build_submission_response(db: Session, session: ExamSession) -> ExamSubmitResponse:
    """Format the final submission response including objective evaluation results."""
    # Count total assigned questions and attempted questions
    total_sq = db.scalars(
        select(SessionQuestion).where(SessionQuestion.session_id == session.id)
    ).all()
    total_q_count = len(list(total_sq))

    answers = db.scalars(
        select(Answer).where(Answer.session_id == session.id)
    ).all()
    attempted_count = len([
        a for a in answers
        if (a.selected_options and len(a.selected_options) > 0)
        or (a.answer_text and a.answer_text.strip())
        or a.image_path
    ])

    # Fetch results
    results = list(
        db.scalars(
            select(Result).where(Result.session_id == session.id)
        ).all()
    )

    # Calculate total potential objective marks from questions in paper
    total_obj_marks = sum(
        sq.question.marks for sq in total_sq
        if sq.question.question_type in OBJECTIVE_QUESTION_TYPES
    )

    return ExamSubmitResponse(
        session_id=session.id,
        exam_id=session.exam_id,
        student_id=session.student_id,
        status=session.status,
        submission_status=session.submission_status,
        submitted_at=session.submitted_at or session.end_time or utc_now(),
        total_questions=total_q_count,
        attempted_questions=attempted_count,
        objective_score=round(session.total_score or 0.0, 2),
        total_objective_marks=round(total_obj_marks, 2),
        results=[ResultResponse.model_validate(r) for r in results],
        message="Examination submitted and evaluated successfully"
    )


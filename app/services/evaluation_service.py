from typing import List, Set, Dict, Any, Optional
from datetime import datetime, timezone
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.base import utc_now
from app.models.exam import Exam
from app.models.session import ExamSession, Answer, Result, SessionQuestion
from app.models.question import QuestionBank
from app.models.enums import QuestionType, ExamSessionStatus


OBJECTIVE_QUESTION_TYPES = {
    QuestionType.MCQ,
    QuestionType.MCQ_SINGLE,
    QuestionType.MULTI_SELECT,
    QuestionType.MCQ_MULTIPLE,
}

SUBJECTIVE_QUESTION_TYPES = {
    QuestionType.SHORT_ANSWER,
    QuestionType.LONG_ANSWER,
    QuestionType.IMAGE_UPLOAD,
    QuestionType.TEXT,
    QuestionType.CODING,
    QuestionType.SUBJECTIVE,
}


def evaluate_session_objective_questions(db: Session, session: ExamSession) -> float:
    """
    Centralized, reusable objective auto-evaluation service for MCQ and Multi-Select answers.
    - Compares submitted option IDs against correct option IDs in QuestionBank options.
    - MCQ: awards full question marks for correct choice, applies configured negative marking for incorrect.
    - Multi-select: uses exact-set matching by default; applies negative marking if incorrect and enabled.
    - Unanswered questions: awarded 0.0 marks with no negative marking penalties.
    - Persists per-question marks in Result table and total objective score on ExamSession.total_score.
    - Preserves subjective and image-upload answers for later grading pipelines without premature grading.
    - Fully idempotent: repeated evaluations do not duplicate records or alter finalized scores.
    """
    exam = session.exam
    enable_negative = bool(exam.enable_negative_marking)
    enable_partial = bool(getattr(exam, "enable_partial_marking", False))
    if not enable_partial and isinstance(exam.proctoring_settings, dict):
        enable_partial = bool(exam.proctoring_settings.get("enable_partial_marking", False))

    # 1. Fetch all assigned questions in candidate's paper
    sq_stmt = (
        select(SessionQuestion)
        .where(SessionQuestion.session_id == session.id)
        .order_by(SessionQuestion.sequence.asc())
    )
    session_questions = list(db.scalars(sq_stmt).all())

    # 2. Map existing answers by question_id
    answers_map: Dict[int, Answer] = {
        ans.question_id: ans for ans in session.answers
    }

    total_objective_score: float = 0.0

    for sq in session_questions:
        q = sq.question
        # Strictly skip and preserve subjective, coding, and image upload questions
        if q.question_type not in OBJECTIVE_QUESTION_TYPES:
            continue

        ans = answers_map.get(q.id)

        # Determine submitted options
        submitted_ids: List[int] = []
        if ans and ans.selected_options is not None:
            if isinstance(ans.selected_options, list):
                submitted_ids = [int(opt_id) for opt_id in ans.selected_options if str(opt_id).isdigit()]
            elif isinstance(ans.selected_options, (int, str)) and str(ans.selected_options).isdigit():
                submitted_ids = [int(ans.selected_options)]

        correct_ids: Set[int] = {opt.id for opt in q.options if opt.is_correct}

        marks_awarded: float = 0.0
        feedback: str = ""

        # Case 1: Unanswered question
        if not submitted_ids:
            marks_awarded = 0.0
            feedback = "Unanswered"

        # Case 2: Single-choice MCQ
        elif q.question_type in (QuestionType.MCQ, QuestionType.MCQ_SINGLE):
            if len(submitted_ids) == 1 and submitted_ids[0] in correct_ids:
                marks_awarded = float(q.marks)
                feedback = "Correct answer"
            else:
                if enable_negative and q.negative_marks > 0:
                    marks_awarded = -float(q.negative_marks)
                    feedback = f"Incorrect answer (-{q.negative_marks} negative marks applied)"
                else:
                    marks_awarded = 0.0
                    feedback = "Incorrect answer"

        # Case 3: Multi-select question (exact-set matching by default, partial marking if enabled)
        elif q.question_type in (QuestionType.MULTI_SELECT, QuestionType.MCQ_MULTIPLE):
            submitted_set = set(submitted_ids)
            if submitted_set == correct_ids and len(correct_ids) > 0:
                marks_awarded = float(q.marks)
                feedback = "Correct answer (exact match)"
            elif enable_partial and len(correct_ids) > 0:
                correct_selected = submitted_set.intersection(correct_ids)
                incorrect_selected = submitted_set.difference(correct_ids)
                if len(incorrect_selected) == 0 and len(correct_selected) > 0:
                    fraction = len(correct_selected) / len(correct_ids)
                    marks_awarded = round(float(q.marks) * fraction, 2)
                    feedback = f"Partially correct ({len(correct_selected)}/{len(correct_ids)} correct options selected)"
                elif len(incorrect_selected) > 0:
                    if enable_negative and q.negative_marks > 0:
                        marks_awarded = -float(q.negative_marks)
                        feedback = f"Incorrect options selected (-{q.negative_marks} negative marks applied)"
                    else:
                        marks_awarded = 0.0
                        feedback = "Incorrect answer"
                else:
                    marks_awarded = 0.0
                    feedback = "Incorrect answer"
            else:
                if enable_negative and q.negative_marks > 0:
                    marks_awarded = -float(q.negative_marks)
                    feedback = f"Incorrect answer (-{q.negative_marks} negative marks applied)"
                else:
                    marks_awarded = 0.0
                    feedback = "Incorrect answer"

        total_objective_score += marks_awarded

        # 3. Persist per-question marks in Result table (idempotent upsert)
        res_stmt = (
            select(Result)
            .where(Result.session_id == session.id, Result.question_id == q.id)
        )
        result = db.scalar(res_stmt)
        if result is None:
            result = Result(
                session_id=session.id,
                question_id=q.id,
                marks_awarded=round(marks_awarded, 2),
                feedback=feedback,
                is_finalized=True,
                evaluated_by=None,
                evaluated_at=utc_now(),
            )
            db.add(result)
        else:
            result.marks_awarded = round(marks_awarded, 2)
            result.feedback = feedback
            result.is_finalized = True
            result.evaluated_at = utc_now()

    # 4. Update session total score
    total_objective_score = round(total_objective_score, 2)
    session.total_score = total_objective_score
    db.flush()

    return total_objective_score


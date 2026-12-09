import logging
from typing import List, Dict, Any, Optional
from sqlalchemy.orm import Session
from sqlalchemy import select, func

from app.models.base import utc_now
from app.models.session import ExamSession, SessionQuestion, Answer, Result, GradeAuditLog
from app.models.question import QuestionBank
from app.models.enums import QuestionType
from app.services.evaluation_service import SUBJECTIVE_QUESTION_TYPES
from app.services.ocr_service import extract_text_from_image
from app.services.llm_grading_service import evaluate_subjective_answer

logger = logging.getLogger("subjective_evaluation")


def evaluate_session_subjective_answers(db: Session, session: ExamSession) -> List[Result]:
    """
    Evaluate all subjective responses for a completed/submitted examination session:
    - Handles short-answer, long-answer, and image-upload question types.
    - If an answer is an image upload, runs OCR and preserves both image and extracted text.
    - Generates AI-suggested marks, feedback, justification, and matched/missed key points.
    - Stores AI suggestions separately from examiner-approved marks.
    - Flags records as pending review (is_finalized=False) so examiners can edit and override.
    - Idempotent: does not overwrite results already finalized by an examiner.
    """
    sq_stmt = (
        select(SessionQuestion)
        .where(SessionQuestion.session_id == session.id)
        .order_by(SessionQuestion.sequence.asc())
    )
    session_questions = list(db.scalars(sq_stmt).all())

    answers_map: Dict[int, Answer] = {
        ans.question_id: ans for ans in session.answers
    }

    evaluated_results: List[Result] = []

    for sq in session_questions:
        q = sq.question
        if q.question_type not in SUBJECTIVE_QUESTION_TYPES:
            continue

        ans = answers_map.get(q.id)

        # Check if already finalized by an examiner
        existing_res = db.scalar(
            select(Result).where(
                Result.session_id == session.id,
                Result.question_id == q.id,
            )
        )
        if existing_res and existing_res.is_finalized:
            evaluated_results.append(existing_res)
            continue

        # Extract answer text
        answer_text_for_eval = ""
        if ans:
            if ans.image_path and not ans.extracted_text:
                # Perform OCR on handwritten image
                ocr_output = extract_text_from_image(ans.image_path)
                ans.extracted_text = ocr_output.get("text", "")
                db.flush()

            answer_text_for_eval = ans.extracted_text or ans.answer_text or ""

        # Run AI evaluation
        ai_eval = evaluate_subjective_answer(
            question_text=q.question_text,
            model_answer=q.model_answer,
            student_answer=answer_text_for_eval,
            max_marks=float(q.marks),
        )

        suggested_marks = ai_eval["suggested_marks"]
        ai_feedback = ai_eval["feedback"]
        ai_justification = ai_eval["justification"]
        key_matched = ai_eval["key_points_matched"]
        key_missed = ai_eval["key_points_missed"]
        ai_rubric_scores = ai_eval.get("ai_rubric_scores")

        if existing_res is None:
            res = Result(
                session_id=session.id,
                question_id=q.id,
                marks_awarded=0.0,  # Provisional 0.0 until examiner finalizes or overrides
                feedback=ai_feedback,
                ai_suggested_marks=suggested_marks,
                ai_feedback=ai_feedback,
                ai_justification=ai_justification,
                ai_key_points_matched=key_matched,
                ai_key_points_missed=key_missed,
                ai_rubric_scores=ai_rubric_scores,
                is_finalized=False,
                evaluated_by=None,
                evaluated_at=utc_now(),
            )
            db.add(res)
            evaluated_results.append(res)
        else:
            existing_res.ai_suggested_marks = suggested_marks
            existing_res.ai_feedback = ai_feedback
            existing_res.ai_justification = ai_justification
            existing_res.ai_key_points_matched = key_matched
            existing_res.ai_key_points_missed = key_missed
            existing_res.ai_rubric_scores = ai_rubric_scores
            existing_res.evaluated_at = utc_now()
            evaluated_results.append(existing_res)

    db.commit()
    return evaluated_results


def grade_subjective_question(
    db: Session,
    session_id: int,
    question_id: int,
    marks_awarded: float,
    feedback: Optional[str],
    examiner_id: int,
    finalize: bool = True,
    rubric_scores: Optional[Dict[str, Any]] = None,
    diagram_annotations: Optional[Dict[str, Any]] = None,
    reason: Optional[str] = None,
    action_name: str = "examiner_grade",
) -> Result:
    """
    Allow an authorized examiner to review, override, and finalize marks for a subjective answer.
    Appends an immutable GradeAuditLog entry and recalculates total session score.
    """
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id))
    if not session:
        raise ValueError(f"Session {session_id} not found")

    question = db.scalar(select(QuestionBank).where(QuestionBank.id == question_id))
    if not question:
        raise ValueError(f"Question {question_id} not found")

    # Validate awarded marks
    if marks_awarded < 0.0 or marks_awarded > float(question.marks):
        raise ValueError(f"Marks awarded ({marks_awarded}) must be between 0.0 and maximum marks ({question.marks})")

    res = db.scalar(
        select(Result).where(
            Result.session_id == session_id,
            Result.question_id == question_id,
        )
    )
    old_marks: Optional[float] = res.marks_awarded if res is not None else None
    old_feedback: Optional[str] = res.feedback if res is not None else None
    rounded_marks = round(marks_awarded, 2)

    if res is None:
        res = Result(
            session_id=session_id,
            question_id=question_id,
            marks_awarded=rounded_marks,
            feedback=feedback,
            rubric_scores=rubric_scores,
            diagram_annotations=diagram_annotations,
            evaluated_by=examiner_id,
            is_finalized=finalize,
            evaluated_at=utc_now(),
        )
        db.add(res)
    else:
        res.marks_awarded = rounded_marks
        if feedback is not None:
            res.feedback = feedback
        if rubric_scores is not None:
            res.rubric_scores = rubric_scores
        if diagram_annotations is not None:
            res.diagram_annotations = diagram_annotations
        res.evaluated_by = examiner_id
        res.is_finalized = finalize
        res.evaluated_at = utc_now()

    db.flush()

    audit_entry = GradeAuditLog(
        result_id=res.id,
        session_id=session_id,
        question_id=question_id,
        actor_id=examiner_id,
        action=action_name,
        old_marks=old_marks,
        new_marks=res.marks_awarded,
        old_feedback=old_feedback,
        new_feedback=res.feedback,
        reason=reason or ("Initial examiner finalization" if old_marks is None else "Examiner grade update"),
        created_at=utc_now(),
    )
    db.add(audit_entry)

    # Recalculate total score for the session
    all_results = list(
        db.scalars(
            select(Result).where(Result.session_id == session_id)
        ).all()
    )
    new_total = sum(r.marks_awarded for r in all_results)
    session.total_score = round(new_total, 2)

    db.commit()
    db.refresh(res)
    return res

import logging
from typing import List, Dict, Any, Optional
from fastapi import APIRouter, Depends, status, Query, HTTPException, Body
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from sqlalchemy import select, func, desc

from app.database.session import get_db
from app.models.base import utc_now
from app.models.user import User
from app.models.exam import Exam
from app.models.session import (
    ExamSession,
    Answer,
    Result,
    SessionQuestion,
    GradeAuditLog,
    ReevaluationRequest,
)
from app.models.question import QuestionBank
from app.models.enums import UserRole, QuestionType, ExamSessionStatus, ReevaluationStatus
from app.auth.dependencies import (
    get_current_active_user,
    require_student,
    require_examiner_or_admin,
)
from app.schemas.session import (
    ResultResponse,
    ReevaluationCreateRequest,
    ReevaluationResolveRequest,
)
from app.services.evaluation_service import SUBJECTIVE_QUESTION_TYPES, OBJECTIVE_QUESTION_TYPES
from app.services.subjective_evaluation_service import (
    evaluate_session_subjective_answers,
    grade_subjective_question,
)

logger = logging.getLogger("grading_routes")

router = APIRouter(tags=["Examiner Grading & Evaluation Queue"])


class GradeSubmissionRequest(BaseModel):
    marks_awarded: float = Field(..., ge=0.0, description="Marks awarded by examiner")
    feedback: Optional[str] = Field(default=None, description="Examiner feedback")
    finalize: bool = Field(default=True, description="Mark question evaluation as finalized")
    rubric_scores: Optional[Dict[str, Any]] = Field(default=None, description="Examiner rubric sub-scores")
    diagram_annotations: Optional[Dict[str, Any]] = Field(default=None, description="Diagram highlight boxes and comment pins")
    reason: Optional[str] = Field(default=None, description="Audit trail reason for grade change")


class QueueItemResponse(BaseModel):
    result_id: Optional[int] = None
    session_id: int
    exam_id: int
    exam_title: str
    student_id: int
    student_name: str
    student_email: str
    question_id: int
    question_type: str
    question_text: str
    difficulty: str
    max_marks: float
    model_answer: Optional[str] = None
    candidate_answer_text: Optional[str] = None
    image_path: Optional[str] = None
    thumbnail_path: Optional[str] = None
    extracted_text: Optional[str] = None
    ai_suggested_marks: Optional[float] = None
    ai_feedback: Optional[str] = None
    ai_justification: Optional[str] = None
    ai_key_points_matched: Optional[List[str]] = None
    ai_key_points_missed: Optional[List[str]] = None
    ai_rubric_scores: Optional[Dict[str, Any]] = None
    rubric_scores: Optional[Dict[str, Any]] = None
    diagram_annotations: Optional[Dict[str, Any]] = None
    examiner_marks_awarded: float = 0.0
    examiner_feedback: Optional[str] = None
    is_finalized: bool = False
    evaluated_at: Optional[str] = None


@router.get(
    "/grading/queue",
    response_model=List[QueueItemResponse],
    summary="Examiner queue of subjective and handwritten answers for review",
)
def get_grading_queue(
    exam_id: Optional[int] = Query(default=None, description="Filter queue by exam ID"),
    filter_status: str = Query(default="all", pattern="^(all|pending|reviewed)$", description="Filter by review status"),
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=100),
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> List[QueueItemResponse]:
    """
    List candidate subjective answers (short answer, long answer, handwritten image upload)
    requiring manual examiner grading or displaying AI recommendations.
    Restricted to authorized Examiners and Administrators.
    """
    # Find all sessions that are submitted
    sess_stmt = select(ExamSession).where(
        ExamSession.submission_status == "submitted"
    )
    if exam_id:
        sess_stmt = sess_stmt.where(ExamSession.exam_id == exam_id)
    
    sessions = list(db.scalars(sess_stmt).all())
    session_ids = [s.id for s in sessions]
    if not session_ids:
        return []

    # Find subjective questions assigned to these sessions
    sq_stmt = (
        select(SessionQuestion, QuestionBank, ExamSession, Exam)
        .join(QuestionBank, SessionQuestion.question_id == QuestionBank.id)
        .join(ExamSession, SessionQuestion.session_id == ExamSession.id)
        .join(Exam, ExamSession.exam_id == Exam.id)
        .where(
            SessionQuestion.session_id.in_(session_ids),
            QuestionBank.question_type.in_(SUBJECTIVE_QUESTION_TYPES),
        )
        .order_by(SessionQuestion.session_id.desc(), SessionQuestion.sequence.asc())
    )
    sq_records = db.execute(sq_stmt).all()

    queue_items: List[QueueItemResponse] = []

    for sq, q, s, ex in sq_records:
        ans = db.scalar(
            select(Answer).where(
                Answer.session_id == s.id,
                Answer.question_id == q.id,
            )
        )
        res = db.scalar(
            select(Result).where(
                Result.session_id == s.id,
                Result.question_id == q.id,
            )
        )

        is_final = res.is_finalized if res else False
        if filter_status == "pending" and is_final:
            continue
        if filter_status == "reviewed" and not is_final:
            continue

        item = QueueItemResponse(
            result_id=res.id if res else None,
            session_id=s.id,
            exam_id=ex.id,
            exam_title=ex.title,
            student_id=s.student_id,
            student_name=s.student.name if s.student else f"Student #{s.student_id}",
            student_email=s.student.email if s.student else "",
            question_id=q.id,
            question_type=q.question_type.value if hasattr(q.question_type, "value") else str(q.question_type),
            question_text=q.question_text,
            difficulty=q.difficulty.value if hasattr(q.difficulty, "value") else str(q.difficulty),
            max_marks=float(q.marks),
            model_answer=q.model_answer,
            candidate_answer_text=ans.answer_text if ans else None,
            image_path=ans.image_path if ans else None,
            thumbnail_path=ans.thumbnail_path if ans else None,
            extracted_text=ans.extracted_text if ans else None,
            ai_suggested_marks=res.ai_suggested_marks if res else None,
            ai_feedback=res.ai_feedback if res else None,
            ai_justification=res.ai_justification if res else None,
            ai_key_points_matched=res.ai_key_points_matched if res else None,
            ai_key_points_missed=res.ai_key_points_missed if res else None,
            ai_rubric_scores=res.ai_rubric_scores if res else None,
            rubric_scores=res.rubric_scores if res else None,
            diagram_annotations=res.diagram_annotations if res else None,
            examiner_marks_awarded=res.marks_awarded if res else 0.0,
            examiner_feedback=res.feedback if res else None,
            is_finalized=is_final,
            evaluated_at=res.evaluated_at.isoformat() if (res and res.evaluated_at) else None,
        )
        queue_items.append(item)

    return queue_items[skip : skip + limit]


@router.post(
    "/grading/sessions/{session_id}/evaluate-subjective",
    summary="Trigger AI evaluation for subjective responses in a session",
)
def trigger_session_ai_grading(
    session_id: int,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    Triggers AI-assisted subjective evaluation (GPT-4o or semantic heuristic)
    and OCR text extraction for handwritten submissions in this session.
    """
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id))
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Session with ID {session_id} not found"
        )
    results = evaluate_session_subjective_answers(db=db, session=session)
    return {
        "session_id": session_id,
        "evaluated_questions_count": len(results),
        "message": "AI subjective evaluation and OCR processed successfully",
    }


@router.post(
    "/grading/sessions/{session_id}/questions/{question_id}/grade",
    response_model=ResultResponse,
    summary="Examiner manual grade submission or mark override",
)
def examiner_grade_question(
    session_id: int,
    question_id: int,
    payload: GradeSubmissionRequest,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> ResultResponse:
    """
    Examiner overrides or approves subjective answer marks.
    Updates Result record and recalculates overall ExamSession.total_score.
    """
    try:
        res = grade_subjective_question(
            db=db,
            session_id=session_id,
            question_id=question_id,
            marks_awarded=payload.marks_awarded,
            feedback=payload.feedback,
            examiner_id=current_user.id,
            finalize=payload.finalize,
            rubric_scores=payload.rubric_scores,
            diagram_annotations=payload.diagram_annotations,
            reason=payload.reason,
        )
        return ResultResponse.model_validate(res)
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )


@router.post(
    "/exams/{id}/publish-results",
    summary="Publish examination results to candidates",
)
def publish_exam_results(
    id: int,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    Finalize and publish examination results.
    After publication, students can view their detailed performance breakdown and cohort percentile.
    """
    exam = db.scalar(select(Exam).where(Exam.id == id))
    if not exam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Exam with ID {id} not found"
        )
    exam.results_published = True
    db.commit()
    return {
        "exam_id": id,
        "results_published": True,
        "message": f"Results for examination '{exam.title}' have been published successfully."
    }


@router.get(
    "/exams/{id}/sessions/{session_id}/student-results",
    summary="Student detailed score report and cohort percentile",
)
def get_student_exam_result(
    id: int,
    session_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    Retrieve comprehensive candidate performance breakdown:
    - Overall score, total questions, correct, incorrect, unanswered.
    - Cohort percentile rank (where sufficient candidate data exists).
    - Question-wise marks and feedback.
    - STRICTLY excludes proctoring logs and suspicion scores from candidate view.
    """
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id, ExamSession.exam_id == id))
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Examination session not found"
        )

    # Authorization: Student must own the session
    if current_user.role == UserRole.STUDENT and session.student_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access forbidden: cannot view another candidate's results"
        )

    exam = session.exam

    # Check publication status for students
    if current_user.role == UserRole.STUDENT and not exam.results_published:
        return {
            "session_id": session.id,
            "exam_id": exam.id,
            "exam_title": exam.title,
            "status": "evaluation_in_progress",
            "message": "Examination submitted. Official results have not been published by the examiner yet.",
            "results_published": False,
        }

    # Gather assigned questions
    sq_stmt = (
        select(SessionQuestion)
        .where(SessionQuestion.session_id == session.id)
        .order_by(SessionQuestion.sequence.asc())
    )
    assigned_questions = list(db.scalars(sq_stmt).all())

    # Map answers & results
    answers_map = {a.question_id: a for a in session.answers}
    results_map = {r.question_id: r for r in session.results}

    total_marks_possible = sum(float(sq.question.marks) for sq in assigned_questions)
    total_score = float(session.total_score or 0.0)

    correct_count = 0
    incorrect_count = 0
    unanswered_count = 0
    question_details = []

    for sq in assigned_questions:
        q = sq.question
        ans = answers_map.get(q.id)
        res = results_map.get(q.id)
        awarded = float(res.marks_awarded) if res else 0.0

        has_attempted = (
            (ans and ans.selected_options)
            or (ans and ans.answer_text and ans.answer_text.strip())
            or (ans and ans.image_path)
        )

        if not has_attempted:
            status_label = "unanswered"
            unanswered_count += 1
        elif awarded >= float(q.marks) * 0.99:
            status_label = "correct"
            correct_count += 1
        elif awarded > 0.0:
            status_label = "partially_correct"
            correct_count += 1
        else:
            status_label = "incorrect"
            incorrect_count += 1

        question_details.append({
            "sequence": sq.sequence,
            "question_id": q.id,
            "question_type": q.question_type.value if hasattr(q.question_type, "value") else str(q.question_type),
            "question_text": q.question_text,
            "marks_awarded": awarded,
            "max_marks": float(q.marks),
            "status": status_label,
            "feedback": res.feedback if res else None,
            "time_spent_seconds": int(sq.time_spent_seconds or 0),
        })

    # Cohort analysis across all submitted sessions for this exam
    cohort_scores = list(
        db.scalars(
            select(ExamSession.total_score)
            .where(
                ExamSession.exam_id == exam.id,
                ExamSession.submission_status == "submitted",
                ExamSession.total_score.isnot(None),
            )
        ).all()
    )

    percentile = None
    rank = None
    cohort_count = len(cohort_scores)
    if cohort_count > 1:
        # Calculate percentile: % of candidates scoring strictly below or equal
        below_count = sum(1 for s in cohort_scores if s < total_score)
        equal_count = sum(1 for s in cohort_scores if s == total_score)
        percentile = round(((below_count + 0.5 * equal_count) / cohort_count) * 100, 1)
        rank = sum(1 for s in cohort_scores if s > total_score) + 1

    return {
        "session_id": session.id,
        "exam_id": exam.id,
        "exam_title": exam.title,
        "subject": exam.subject,
        "results_published": True,
        "total_score": round(total_score, 2),
        "total_marks_possible": round(total_marks_possible, 2),
        "percentage": round((total_score / total_marks_possible * 100) if total_marks_possible > 0 else 0.0, 1),
        "total_questions": len(assigned_questions),
        "correct_questions": correct_count,
        "incorrect_questions": incorrect_count,
        "unanswered_questions": unanswered_count,
        "cohort_stats": {
            "total_candidates": cohort_count,
            "cohort_percentile": percentile,
            "cohort_rank": rank,
            "cohort_average": round(sum(cohort_scores) / cohort_count, 2) if cohort_count > 0 else None,
            "cohort_highest": max(cohort_scores) if cohort_scores else None,
        },
        "questions": question_details,
    }


@router.post(
    "/exams/{id}/unpublish-results",
    summary="Retract / unpublish examination results (Examiner / Admin)",
)
def unpublish_exam_results(
    id: int,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """Gate result visibility by unpublishing results during grade corrections."""
    exam = db.scalar(select(Exam).where(Exam.id == id))
    if not exam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Exam with ID {id} not found",
        )
    exam.results_published = False
    db.commit()
    return {
        "exam_id": id,
        "results_published": False,
        "message": f"Results for examination '{exam.title}' have been unpublished.",
    }


def _percentile(sorted_vals: List[float], pct: float) -> Optional[float]:
    if not sorted_vals:
        return None
    if len(sorted_vals) == 1:
        return round(sorted_vals[0], 2)
    idx = (pct / 100.0) * (len(sorted_vals) - 1)
    lo = int(idx)
    hi = min(len(sorted_vals) - 1, lo + 1)
    frac = idx - lo
    return round(sorted_vals[lo] * (1 - frac) + sorted_vals[hi] * frac, 2)


@router.get(
    "/exams/{id}/analytics",
    summary="Cohort score distribution, percentiles, and per-question diagnostics (Examiner / Admin)",
)
def get_exam_analytics(
    id: int,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """Compute cohort diagnostics and per-question accuracy, observed difficulty, and time spent."""
    exam = db.scalar(select(Exam).where(Exam.id == id))
    if not exam:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Exam with ID {id} not found",
        )

    sessions = list(db.scalars(select(ExamSession).where(ExamSession.exam_id == id)).all())
    submitted_sessions = [s for s in sessions if s.submission_status == "submitted"]

    status_counts = {
        "total_sessions": len(sessions),
        "submitted": len(submitted_sessions),
        "in_progress": sum(1 for s in sessions if s.status == ExamSessionStatus.IN_PROGRESS),
        "completed": sum(1 for s in sessions if s.status == ExamSessionStatus.COMPLETED),
        "timed_out": sum(1 for s in sessions if s.status == ExamSessionStatus.TIMED_OUT),
        "terminated": sum(1 for s in sessions if s.status == ExamSessionStatus.TERMINATED),
    }

    # Gather question diagnostics across submitted sessions
    sq_rows = db.execute(
        select(SessionQuestion, QuestionBank)
        .join(QuestionBank, SessionQuestion.question_id == QuestionBank.id)
        .join(ExamSession, SessionQuestion.session_id == ExamSession.id)
        .where(ExamSession.exam_id == id, ExamSession.submission_status == "submitted")
    ).all()

    sub_ids = [s.id for s in submitted_sessions]
    results_by_sq: Dict[tuple[int, int], Result] = {}
    if sub_ids:
        for r in db.scalars(select(Result).where(Result.session_id.in_(sub_ids))).all():
            results_by_sq[(r.session_id, r.question_id)] = r

    # Compute max possible marks per session and question aggregates
    session_max_marks: Dict[int, float] = {}
    q_agg: Dict[int, Dict[str, Any]] = {}

    for sq, q in sq_rows:
        session_max_marks[sq.session_id] = session_max_marks.get(sq.session_id, 0.0) + float(q.marks)
        bucket = q_agg.setdefault(
            q.id,
            {
                "question_id": q.id,
                "question_text": q.question_text,
                "question_type": q.question_type.value if hasattr(q.question_type, "value") else str(q.question_type),
                "configured_difficulty": q.difficulty.value if hasattr(q.difficulty, "value") else str(q.difficulty),
                "max_marks": float(q.marks),
                "attempts": 0,
                "marks_list": [],
                "time_list": [],
            },
        )
        bucket["attempts"] += 1
        res = results_by_sq.get((sq.session_id, q.id))
        bucket["marks_list"].append(float(res.marks_awarded) if res else 0.0)
        bucket["time_list"].append(int(sq.time_spent_seconds or 0))

    pct_scores: List[float] = []
    raw_scores: List[float] = []
    for s in submitted_sessions:
        score = float(s.total_score or 0.0)
        max_p = session_max_marks.get(s.id, 0.0)
        raw_scores.append(score)
        pct = (score / max_p * 100.0) if max_p > 0 else 0.0
        pct_scores.append(round(min(100.0, max(0.0, pct)), 2))

    sorted_pcts = sorted(pct_scores)
    histogram = [
        {"range": "0-20%", "count": sum(1 for p in pct_scores if p < 20)},
        {"range": "20-40%", "count": sum(1 for p in pct_scores if 20 <= p < 40)},
        {"range": "40-60%", "count": sum(1 for p in pct_scores if 40 <= p < 60)},
        {"range": "60-80%", "count": sum(1 for p in pct_scores if 60 <= p < 80)},
        {"range": "80-100%", "count": sum(1 for p in pct_scores if p >= 80)},
    ]

    question_diagnostics = []
    for q_id, data in q_agg.items():
        attempts = data["attempts"]
        avg_marks = sum(data["marks_list"]) / attempts if attempts > 0 else 0.0
        avg_time = sum(data["time_list"]) / attempts if attempts > 0 else 0.0
        acc_pct = (avg_marks / data["max_marks"] * 100.0) if data["max_marks"] > 0 else 0.0
        observed_diff = "easy" if acc_pct >= 75 else ("medium" if acc_pct >= 45 else "hard")
        question_diagnostics.append({
            "question_id": q_id,
            "question_text": data["question_text"],
            "question_type": data["question_type"],
            "configured_difficulty": data["configured_difficulty"],
            "observed_difficulty": observed_diff,
            "max_marks": data["max_marks"],
            "attempts": attempts,
            "average_marks": round(avg_marks, 2),
            "accuracy_pct": round(acc_pct, 1),
            "average_time_spent_seconds": round(avg_time, 1),
        })

    pass_count = sum(1 for p in pct_scores if p >= 40.0)
    return {
        "exam_id": exam.id,
        "exam_title": exam.title,
        "results_published": exam.results_published,
        "session_counts": status_counts,
        "cohort_distribution": {
            "count": len(pct_scores),
            "mean_percentage": round(sum(pct_scores) / len(pct_scores), 2) if pct_scores else None,
            "mean_raw_score": round(sum(raw_scores) / len(raw_scores), 2) if raw_scores else None,
            "min_percentage": min(sorted_pcts) if sorted_pcts else None,
            "max_percentage": max(sorted_pcts) if sorted_pcts else None,
            "pass_rate_pct": round((pass_count / len(pct_scores)) * 100.0, 1) if pct_scores else None,
            "percentiles": {
                "p25": _percentile(sorted_pcts, 25),
                "p50": _percentile(sorted_pcts, 50),
                "p75": _percentile(sorted_pcts, 75),
                "p90": _percentile(sorted_pcts, 90),
            },
            "histogram": histogram,
        },
        "question_diagnostics": question_diagnostics,
    }


@router.get(
    "/grading/sessions/{session_id}/audit-trail",
    summary="Retrieve immutable grade audit trail for a session",
)
def get_session_grade_audit_trail(
    session_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
) -> List[Dict[str, Any]]:
    """
    Return chronological grade audit entries (actor, timestamp, old/new marks & feedback, reason).
    Students may only view their own session's audit trail after results are published.
    """
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id))
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")

    if current_user.role == UserRole.STUDENT:
        if session.student_id != current_user.id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access forbidden")
        if not session.exam.results_published:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Audit trail is unavailable until official results are published",
            )

    logs = list(
        db.scalars(
            select(GradeAuditLog)
            .where(GradeAuditLog.session_id == session_id)
            .order_by(desc(GradeAuditLog.created_at), desc(GradeAuditLog.id))
        ).all()
    )
    return [
        {
            "id": log.id,
            "result_id": log.result_id,
            "session_id": log.session_id,
            "question_id": log.question_id,
            "actor_id": log.actor_id,
            "actor_name": log.actor.name if log.actor else "System",
            "actor_role": log.actor.role.value if (log.actor and hasattr(log.actor.role, "value")) else None,
            "action": log.action,
            "old_marks": log.old_marks,
            "new_marks": log.new_marks,
            "old_feedback": log.old_feedback,
            "new_feedback": log.new_feedback,
            "reason": log.reason,
            "created_at": log.created_at.isoformat(),
        }
        for log in logs
    ]


@router.post(
    "/exams/{id}/sessions/{session_id}/reevaluations",
    status_code=status.HTTP_201_CREATED,
    summary="Submit a candidate re-evaluation / appeal request (gated by result publication)",
)
def submit_reevaluation_request(
    id: int,
    session_id: int,
    payload: ReevaluationCreateRequest,
    current_user: User = Depends(require_student),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """Create a re-evaluation appeal for a question once exam results are published."""
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id, ExamSession.exam_id == id))
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Examination session not found")
    if session.student_id != current_user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cannot appeal another candidate's session")
    if not session.exam.results_published:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Re-evaluation requests are only allowed after results are published",
        )

    sq = db.scalar(
        select(SessionQuestion).where(
            SessionQuestion.session_id == session_id,
            SessionQuestion.question_id == payload.question_id,
        )
    )
    if not sq:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Question not assigned to this session")

    existing_pending = db.scalar(
        select(ReevaluationRequest).where(
            ReevaluationRequest.session_id == session_id,
            ReevaluationRequest.question_id == payload.question_id,
            ReevaluationRequest.status == ReevaluationStatus.PENDING.value,
        )
    )
    if existing_pending:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A pending re-evaluation request already exists for this question",
        )

    req = ReevaluationRequest(
        session_id=session_id,
        question_id=payload.question_id,
        student_id=current_user.id,
        reason=payload.reason.strip(),
        status=ReevaluationStatus.PENDING.value,
        created_at=utc_now(),
    )
    db.add(req)
    db.commit()
    db.refresh(req)

    return {
        "id": req.id,
        "session_id": req.session_id,
        "question_id": req.question_id,
        "student_id": req.student_id,
        "reason": req.reason,
        "status": req.status,
        "resolution_notes": req.resolution_notes,
        "resolved_at": None,
        "created_at": req.created_at.isoformat(),
    }


@router.get(
    "/exams/{id}/sessions/{session_id}/reevaluations",
    summary="List re-evaluation requests for a session",
)
def list_session_reevaluations(
    id: int,
    session_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
) -> List[Dict[str, Any]]:
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id, ExamSession.exam_id == id))
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Examination session not found")

    if current_user.role == UserRole.STUDENT:
        if session.student_id != current_user.id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access forbidden")
        if not session.exam.results_published:
            return []

    reqs = list(
        db.scalars(
            select(ReevaluationRequest)
            .where(ReevaluationRequest.session_id == session_id)
            .order_by(desc(ReevaluationRequest.created_at))
        ).all()
    )
    return [
        {
            "id": r.id,
            "session_id": r.session_id,
            "question_id": r.question_id,
            "student_id": r.student_id,
            "reason": r.reason,
            "status": r.status,
            "resolution_notes": r.resolution_notes,
            "resolved_by": r.resolved_by,
            "resolved_at": r.resolved_at.isoformat() if r.resolved_at else None,
            "created_at": r.created_at.isoformat(),
        }
        for r in reqs
    ]


@router.get(
    "/grading/reevaluations",
    summary="List all re-evaluation appeals for Examiner / Admin review",
)
def list_all_reevaluations(
    exam_id: Optional[int] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> List[Dict[str, Any]]:
    stmt = (
        select(ReevaluationRequest, ExamSession, Exam, QuestionBank)
        .join(ExamSession, ReevaluationRequest.session_id == ExamSession.id)
        .join(Exam, ExamSession.exam_id == Exam.id)
        .join(QuestionBank, ReevaluationRequest.question_id == QuestionBank.id)
        .order_by(desc(ReevaluationRequest.created_at))
    )
    if exam_id is not None:
        stmt = stmt.where(Exam.id == exam_id)
    if status_filter:
        stmt = stmt.where(ReevaluationRequest.status == status_filter)

    rows = db.execute(stmt).all()
    out = []
    for req, sess, ex, q in rows:
        res = db.scalar(
            select(Result).where(Result.session_id == sess.id, Result.question_id == q.id)
        )
        out.append({
            "id": req.id,
            "session_id": req.session_id,
            "exam_id": ex.id,
            "exam_title": ex.title,
            "question_id": q.id,
            "question_text": q.question_text,
            "max_marks": float(q.marks),
            "current_marks": float(res.marks_awarded) if res else 0.0,
            "student_id": req.student_id,
            "student_name": req.student.name if req.student else f"Student #{req.student_id}",
            "student_email": req.student.email if req.student else "",
            "reason": req.reason,
            "status": req.status,
            "resolution_notes": req.resolution_notes,
            "resolved_by": req.resolved_by,
            "resolved_at": req.resolved_at.isoformat() if req.resolved_at else None,
            "created_at": req.created_at.isoformat(),
        })
    return out


@router.post(
    "/grading/reevaluations/{request_id}/resolve",
    summary="Approve or reject a candidate re-evaluation request (Examiner / Admin)",
)
def resolve_reevaluation_request(
    request_id: int,
    payload: ReevaluationResolveRequest,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    req = db.scalar(select(ReevaluationRequest).where(ReevaluationRequest.id == request_id))
    if not req:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Re-evaluation request not found")

    if payload.action == "approve" and payload.new_marks is not None:
        try:
            grade_subjective_question(
                db=db,
                session_id=req.session_id,
                question_id=req.question_id,
                marks_awarded=payload.new_marks,
                feedback=payload.new_feedback,
                examiner_id=current_user.id,
                finalize=True,
                reason=f"Re-evaluation appeal #{req.id}: {payload.resolution_notes}",
                action_name="reevaluation_approved",
            )
        except ValueError as e:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))

    req.status = (
        ReevaluationStatus.APPROVED.value
        if payload.action == "approve"
        else ReevaluationStatus.REJECTED.value
    )
    req.resolution_notes = payload.resolution_notes
    req.resolved_by = current_user.id
    req.resolved_at = utc_now()
    db.commit()
    db.refresh(req)

    return {
        "id": req.id,
        "session_id": req.session_id,
        "question_id": req.question_id,
        "status": req.status,
        "resolution_notes": req.resolution_notes,
        "resolved_by": req.resolved_by,
        "resolved_at": req.resolved_at.isoformat() if req.resolved_at else None,
    }

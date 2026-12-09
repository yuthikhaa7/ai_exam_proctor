import json
import logging
from datetime import datetime, timezone
from typing import Dict, Any, Optional, Set, List
from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect, status, HTTPException, Query
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.database.session import get_db
from app.services.scheduler_service import get_db_session
from app.models.base import utc_now
from app.models.user import User
from app.models.exam import Exam
from app.models.session import ExamSession, ProctorEvent, SessionQuestion
from app.models.enums import UserRole, ProctorEventType, ExamSessionStatus
from app.auth.dependencies import (
    get_current_active_user,
    require_examiner_or_admin,
    get_exam_session_context,
)
from app.auth.jwt import decode_access_token
from app.schemas.session import ProctorEventCreate, ProctorEventResponse, ProctorReviewRequest
from app.services.proctoring_service import (
    record_proctor_event_with_outcome,
    get_session_proctor_telemetry,
    normalize_proctor_event_type,
    update_proctor_review,
)

logger = logging.getLogger("proctoring_routes")

router = APIRouter(tags=["AI Proctoring Engine"])


class ConnectionManager:
    """
    Thread-safe connection manager maintaining active student WebSocket connections.
    Enforces the single active session rule per student-exam pair.
    """
    def __init__(self):
        # Maps (exam_id, student_id) -> WebSocket
        self.active_sessions: Dict[tuple[int, int], WebSocket] = {}

    async def connect(self, websocket: WebSocket, exam_id: int, student_id: int):
        key = (exam_id, student_id)
        if key in self.active_sessions:
            # Enforce single active session: close prior stale connection
            prev_ws = self.active_sessions[key]
            try:
                await prev_ws.send_json({
                    "type": "error",
                    "code": "CONCURRENT_SESSION_DETECTED",
                    "message": "Another proctoring session was initiated for this examination."
                })
                await prev_ws.close(code=1008)
            except Exception:
                pass
        self.active_sessions[key] = websocket

    def disconnect(self, exam_id: int, student_id: int, websocket: WebSocket):
        key = (exam_id, student_id)
        if key in self.active_sessions and self.active_sessions[key] == websocket:
            del self.active_sessions[key]


manager = ConnectionManager()


@router.websocket("/ws/proctor/{session_id}")
async def proctor_websocket_endpoint(
    websocket: WebSocket,
    session_id: int,
    token: Optional[str] = Query(default=None),
):
    """
    WebSocket proctoring telemetry channel:
    - Authenticates student using session token or JWT query parameter.
    - Heartbeat message expected every 10 seconds (acknowledges with heartbeat_ack).
    - Logs browser events: no_face, gaze_deviation, multiple_faces, tab_switch.
    - Enforces one active session per student-exam pair.
    - Handles unexpected disconnections and seamless reconnections.
    """
    await websocket.accept()

    # 1. Authenticate token
    auth_token = token
    if not auth_token:
        # Await initial auth message if not provided in query param
        try:
            init_msg = await websocket.receive_json()
            if init_msg.get("type") == "auth":
                auth_token = init_msg.get("token")
        except Exception:
            await websocket.close(code=1008, reason="Missing authentication token")
            return

    if not auth_token:
        await websocket.close(code=1008, reason="Missing authentication token")
        return

    payload = decode_access_token(auth_token)
    if not payload:
        await websocket.close(code=1008, reason="Invalid or expired token")
        return

    user_id = payload.get("user_id")
    token_session_id = payload.get("session_id")
    role = payload.get("role")

    # Verify session in DB
    db: Session = get_db_session()
    try:
        session_obj = db.scalar(select(ExamSession).where(ExamSession.id == session_id))
        if not session_obj:
            await websocket.close(code=1008, reason="Exam session not found")
            return

        # Ensure ownership if student
        if role == UserRole.STUDENT and session_obj.student_id != user_id:
            await websocket.close(code=1008, reason="Session ownership mismatch")
            return

        exam_id = session_obj.exam_id
        student_id = session_obj.student_id

        # Register connection and enforce single active session
        await manager.connect(websocket, exam_id=exam_id, student_id=student_id)

        if session_obj.status == ExamSessionStatus.TERMINATED:
            await websocket.send_json({
                "type": "session_terminated",
                "session_id": session_id,
                "session_status": "terminated",
                "termination_reason": session_obj.termination_reason or "proctor_threshold_exceeded",
                "activity_type": session_obj.terminated_activity,
                "proctor_warning_counts": dict(session_obj.proctor_warning_counts or {}),
            })
            await websocket.close(code=1008, reason="Session terminated")
            return

        # Send connection established ack
        await websocket.send_json({
            "type": "connected",
            "session_id": session_id,
            "server_time": utc_now().isoformat(),
            "heartbeat_interval_seconds": 10,
            "proctor_warning_counts": dict(session_obj.proctor_warning_counts or {}),
        })

        # Main message loop
        while True:
            data = await websocket.receive_json()
            msg_type = data.get("type")

            db.refresh(session_obj)
            if session_obj.status != ExamSessionStatus.IN_PROGRESS:
                if session_obj.status == ExamSessionStatus.TERMINATED:
                    await websocket.send_json({
                        "type": "session_terminated",
                        "session_id": session_id,
                        "session_status": "terminated",
                        "termination_reason": session_obj.termination_reason or "proctor_threshold_exceeded",
                        "activity_type": session_obj.terminated_activity,
                        "proctor_warning_counts": dict(session_obj.proctor_warning_counts or {}),
                    })
                await websocket.close(code=1000)
                break

            if msg_type == "heartbeat":
                # Optional per-question time increment
                active_qid = data.get("active_question_id")
                elapsed_sec = data.get("elapsed_seconds")
                if isinstance(active_qid, int) and isinstance(elapsed_sec, int) and 0 < elapsed_sec <= 60:
                    sq = db.scalar(
                        select(SessionQuestion).where(
                            SessionQuestion.session_id == session_id,
                            SessionQuestion.question_id == active_qid,
                        )
                    )
                    if sq:
                        sq.time_spent_seconds = (sq.time_spent_seconds or 0) + elapsed_sec
                        db.commit()

                # Heartbeat reception: respond with server timestamp
                await websocket.send_json({
                    "type": "heartbeat_ack",
                    "timestamp": utc_now().isoformat(),
                    "status": "active",
                })

            elif msg_type == "event":
                # Record proctoring telemetry event
                event_name = data.get("event_type")
                metadata = data.get("metadata", {})
                suspicion_points = data.get("suspicion_points")
                question_id = data.get("question_id") or (metadata.get("question_id") if isinstance(metadata, dict) else None)

                try:
                    ev_enum = normalize_proctor_event_type(event_name)
                    _, outcome = record_proctor_event_with_outcome(
                        db=db,
                        session_id=session_id,
                        event_type=ev_enum,
                        suspicion_points=suspicion_points,
                        event_metadata=metadata,
                        question_id=question_id,
                    )
                    # Respond with ack (DO NOT expose suspicion score to student)
                    await websocket.send_json({
                        "type": "event_ack",
                        "event_type": ev_enum.value,
                        "timestamp": utc_now().isoformat(),
                        "warning_count": outcome.get("warning_count"),
                        "warning_limit": outcome.get("warning_limit"),
                        "proctor_warning_counts": outcome.get("proctor_warning_counts"),
                        "session_terminated": outcome.get("session_terminated", False),
                        "termination_reason": outcome.get("termination_reason"),
                        "terminated_activity": outcome.get("terminated_activity"),
                    })
                    if outcome.get("session_terminated"):
                        await websocket.send_json({
                            "type": "session_terminated",
                            "session_id": session_id,
                            "session_status": "terminated",
                            "termination_reason": outcome.get("termination_reason"),
                            "activity_type": outcome.get("terminated_activity"),
                            "warning_count": outcome.get("warning_count"),
                            "proctor_warning_counts": outcome.get("proctor_warning_counts"),
                        })
                        await websocket.close(code=1000)
                        break
                except ValueError:
                    logger.warning(f"Unrecognized proctor event type '{event_name}'")
                    await websocket.send_json({
                        "type": "error",
                        "message": f"Unknown event type: {event_name}",
                    })

    except WebSocketDisconnect:
        logger.info(f"Proctoring WebSocket disconnected for session {session_id}")
    except Exception as exc:
        logger.error(f"Error in proctoring WebSocket for session {session_id}: {exc}")
    finally:
        if 'exam_id' in locals() and 'student_id' in locals():
            manager.disconnect(exam_id=exam_id, student_id=student_id, websocket=websocket)
        db.close()


@router.post(
    "/exams/{id}/proctor/events",
    response_model=ProctorEventResponse,
    summary="Candidate proctoring event telemetry endpoint (HTTP REST)",
)
def record_candidate_proctor_event(
    id: int,
    event_in: ProctorEventCreate,
    session_context: tuple[ExamSession, User] = Depends(get_exam_session_context),
    db: Session = Depends(get_db),
) -> ProctorEventResponse:
    """
    Log proctor telemetry via HTTP POST:
    - Deduplicates identical events within 3 seconds.
    - Tracks independent per-activity warning counts and auto-terminates at limit (default 3).
    - Updates per-session suspicion score (0-100).
    - Exposes event ID, timestamp, and warning counts, never internal suspicion score.
    """
    session, student = session_context
    if session.status != ExamSessionStatus.IN_PROGRESS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Examination session is already submitted or terminated"
        )

    ev, outcome = record_proctor_event_with_outcome(
        db=db,
        session_id=session.id,
        event_type=event_in.event_type,
        suspicion_points=event_in.suspicion_points,
        event_metadata=event_in.event_metadata,
        question_id=event_in.question_id,
    )
    if not ev:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Could not record proctor event"
        )
    resp = ProctorEventResponse.model_validate(ev)
    resp.warning_count = outcome.get("warning_count")
    resp.warning_limit = outcome.get("warning_limit")
    resp.proctor_warning_counts = outcome.get("proctor_warning_counts")
    resp.session_terminated = bool(outcome.get("session_terminated", False))
    resp.session_status = outcome.get("session_status")
    resp.termination_reason = outcome.get("termination_reason")
    resp.terminated_activity = outcome.get("terminated_activity")
    return resp


@router.get(
    "/exams/{id}/sessions/{session_id}/proctor/summary",
    summary="Examiner inspection of proctoring events and suspicion score",
)
def get_session_proctor_summary(
    id: int,
    session_id: int,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    Retrieve comprehensive proctoring analytics and suspicion score for an exam session.
    STRICTLY RESTRICTED to Examiners and Administrators.
    Students attempting access will receive 403 Forbidden.
    """
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id, ExamSession.exam_id == id))
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Exam session {session_id} not found for exam {id}"
        )
    return get_session_proctor_telemetry(db=db, session_id=session_id)


@router.post(
    "/exams/{id}/sessions/{session_id}/proctor/review",
    summary="Update human proctor review status and notes (Examiner / Admin)",
)
def review_session_proctoring(
    id: int,
    session_id: int,
    payload: ProctorReviewRequest,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """Allow an examiner or admin to record a human integrity review decision."""
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id, ExamSession.exam_id == id))
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Exam session {session_id} not found for exam {id}"
        )
    updated = update_proctor_review(
        db=db,
        session_id=session_id,
        reviewer_id=current_user.id,
        review_status=payload.review_status,
        review_notes=payload.review_notes,
    )
    return {
        "session_id": updated.id,
        "proctor_review_status": updated.proctor_review_status,
        "proctor_review_notes": updated.proctor_review_notes,
        "proctor_reviewed_by": updated.proctor_reviewed_by,
        "proctor_reviewed_at": updated.proctor_reviewed_at.isoformat() if updated.proctor_reviewed_at else None,
    }


@router.get(
    "/exams/{id}/proctor/sessions",
    summary="List all exam sessions with suspicion scores (Examiner / Admin)",
)
def list_exam_sessions_proctor_status(
    id: int,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> List[Dict[str, Any]]:
    """
    List all candidate sessions for an exam with real-time suspicion scores and proctoring status.
    Examiner / Admin view only.
    """
    stmt = (
        select(ExamSession)
        .where(ExamSession.exam_id == id)
        .order_by(ExamSession.id.asc())
    )
    sessions = list(db.scalars(stmt).all())

    return [
        {
            "session_id": s.id,
            "student_id": s.student_id,
            "student_name": s.student.name if s.student else f"Student #{s.student_id}",
            "student_email": s.student.email if s.student else "",
            "status": s.status.value if hasattr(s.status, "value") else str(s.status),
            "submission_status": s.submission_status,
            "started_at": s.start_time.isoformat() if s.start_time else None,
            "submitted_at": s.submitted_at.isoformat() if s.submitted_at else None,
            "suspicion_score": s.suspicion_score,
            "proctor_warning_counts": dict(s.proctor_warning_counts or {}),
            "termination_reason": s.termination_reason,
            "terminated_activity": s.terminated_activity,
            "proctor_review_status": s.proctor_review_status,
            "proctor_review_notes": s.proctor_review_notes,
            "total_score": s.total_score,
        }
        for s in sessions
    ]

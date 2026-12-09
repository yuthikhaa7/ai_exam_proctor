import logging
from datetime import datetime, timezone, timedelta
from typing import Dict, Any, Optional, List, Tuple
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified
from sqlalchemy import select, func, desc

from app.models.base import utc_now
from app.models.session import ExamSession, ProctorEvent
from app.models.enums import ProctorEventType, ExamSessionStatus, ProctorReviewStatus
from app.services.evaluation_service import evaluate_session_objective_questions
from app.services.scheduler_service import cancel_session_job

logger = logging.getLogger("exam_proctoring")

# Standard event weight defaults
DEFAULT_EVENT_WEIGHTS = {
    ProctorEventType.NO_FACE: 10,
    ProctorEventType.MULTIPLE_FACES: 25,
    ProctorEventType.TAB_SWITCH: 15,
    ProctorEventType.WINDOW_BLUR: 10,
    ProctorEventType.GAZE_DEVIATION: 5,
    ProctorEventType.UNAUTHORIZED_DEVICE: 20,
    ProctorEventType.VOICE_DETECTED: 10,
    ProctorEventType.BROWSER_RESIZE: 5,
    ProctorEventType.FULL_SCREEN_EXIT: 10,
    ProctorEventType.OTHER: 5,
}

EVENT_TYPE_ALIASES = {
    "gaze_away": ProctorEventType.GAZE_DEVIATION,
    "fullscreen_exit": ProctorEventType.FULL_SCREEN_EXIT,
    "audio_anomaly": ProctorEventType.VOICE_DETECTED,
}

DEDUPLICATION_WINDOW_SECONDS = 3.0
DEFAULT_WARNING_LIMIT_PER_ACTIVITY = 3


def normalize_proctor_event_type(raw_event: ProctorEventType | str) -> ProctorEventType:
    """Normalize client activity aliases to canonical ProctorEventType enum values."""
    if isinstance(raw_event, ProctorEventType):
        return raw_event
    cleaned = str(raw_event).strip().lower()
    if cleaned in EVENT_TYPE_ALIASES:
        return EVENT_TYPE_ALIASES[cleaned]
    return ProctorEventType(cleaned)


def get_warning_limit_for_session(session: ExamSession) -> int:
    """Resolve per-activity warning limit (defaults to 3)."""
    settings = session.exam.proctoring_settings if session.exam else {}
    if isinstance(settings, dict) and settings.get("max_warnings_per_activity") is not None:
        try:
            val = int(settings["max_warnings_per_activity"])
            return max(1, val)
        except (TypeError, ValueError):
            pass
    return DEFAULT_WARNING_LIMIT_PER_ACTIVITY


def calculate_session_suspicion_score(db: Session, session_id: int) -> int:
    """
    Calculate normalized 0-100 suspicion score for an examination session.
    Treats signals as indicators, applying logarithmic / bounded accumulation
    and capping at 100.
    """
    events = list(
        db.scalars(
            select(ProctorEvent).where(ProctorEvent.session_id == session_id)
        ).all()
    )

    if not events:
        return 0

    raw_score = sum(ev.suspicion_points for ev in events)
    # Bounded score between 0 and 100
    normalized_score = min(100, max(0, int(raw_score)))
    return normalized_score


def record_proctor_event_with_outcome(
    db: Session,
    session_id: int,
    event_type: ProctorEventType | str,
    suspicion_points: Optional[int] = None,
    event_metadata: Optional[Dict[str, Any]] = None,
    question_id: Optional[int] = None,
) -> Tuple[Optional[ProctorEvent], Dict[str, Any]]:
    """
    Store proctor telemetry event with deduplication protection and per-activity 3-warning tracking:
    - Normalizes activity aliases (e.g. gaze_away, fullscreen_exit, audio_anomaly).
    - Skips duplicate identical event_type within DEDUPLICATION_WINDOW_SECONDS without incrementing warnings.
    - Tracks independent per-activity warning counts in ExamSession.proctor_warning_counts.
    - Auto-terminates the session when any single activity reaches >= warning_limit (default 3).
    """
    canonical_type = normalize_proctor_event_type(event_type)
    activity_key = canonical_type.value
    now = utc_now()

    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id))
    if not session:
        return None, {"error": "Session not found"}

    warning_limit = get_warning_limit_for_session(session)
    counts = dict(session.proctor_warning_counts or {})

    # If session already ended/terminated, do not record new active warnings
    if session.status != ExamSessionStatus.IN_PROGRESS:
        return None, {
            "warning_count": int(counts.get(activity_key, 0)),
            "warning_limit": warning_limit,
            "proctor_warning_counts": counts,
            "session_terminated": session.status == ExamSessionStatus.TERMINATED,
            "session_status": session.status,
            "termination_reason": session.termination_reason,
            "terminated_activity": session.terminated_activity,
            "already_ended": True,
        }

    # Deduplication check against recent events
    recent_cutoff = now - timedelta(seconds=DEDUPLICATION_WINDOW_SECONDS)
    recent_dup_stmt = (
        select(ProctorEvent)
        .where(
            ProctorEvent.session_id == session_id,
            ProctorEvent.event_type == canonical_type,
            ProctorEvent.timestamp >= recent_cutoff,
        )
        .limit(1)
    )
    dup = db.scalar(recent_dup_stmt)
    if dup:
        logger.debug(f"Skipping duplicate proctor event {canonical_type} for session {session_id}")
        return dup, {
            "warning_count": int(counts.get(activity_key, 0)),
            "warning_limit": warning_limit,
            "proctor_warning_counts": counts,
            "session_terminated": False,
            "session_status": session.status,
            "termination_reason": session.termination_reason,
            "terminated_activity": session.terminated_activity,
            "deduplicated": True,
        }

    if suspicion_points is None or suspicion_points <= 0:
        suspicion_points = DEFAULT_EVENT_WEIGHTS.get(canonical_type, 5)

    merged_meta = dict(event_metadata or {})
    merged_meta.setdefault("session_id", session_id)
    if question_id is not None:
        merged_meta.setdefault("question_id", question_id)

    event = ProctorEvent(
        session_id=session_id,
        event_type=canonical_type,
        suspicion_points=suspicion_points,
        timestamp=now,
        event_metadata=merged_meta,
    )
    db.add(event)
    db.flush()

    # Update suspicion score and independent per-activity warning counter
    new_score = calculate_session_suspicion_score(db, session_id)
    session.suspicion_score = new_score

    new_count = int(counts.get(activity_key, 0)) + 1
    counts[activity_key] = new_count
    session.proctor_warning_counts = counts
    flag_modified(session, "proctor_warning_counts")

    terminated_now = False
    if new_count >= warning_limit and session.status == ExamSessionStatus.IN_PROGRESS:
        session.status = ExamSessionStatus.TERMINATED
        session.submission_status = "submitted"
        session.end_time = now
        session.submitted_at = now
        session.termination_reason = "proctor_threshold_exceeded"
        session.terminated_activity = activity_key
        evaluate_session_objective_questions(db, session)
        cancel_session_job(session.id)
        terminated_now = True

    db.flush()
    db.commit()
    db.refresh(event)
    db.refresh(session)

    return event, {
        "warning_count": new_count,
        "warning_limit": warning_limit,
        "proctor_warning_counts": dict(session.proctor_warning_counts or {}),
        "session_terminated": terminated_now or session.status == ExamSessionStatus.TERMINATED,
        "session_status": session.status,
        "termination_reason": session.termination_reason,
        "terminated_activity": session.terminated_activity,
        "deduplicated": False,
    }


def record_proctor_event(
    db: Session,
    session_id: int,
    event_type: ProctorEventType | str,
    suspicion_points: Optional[int] = None,
    event_metadata: Optional[Dict[str, Any]] = None,
) -> Optional[ProctorEvent]:
    """Backward-compatible wrapper returning the created/deduplicated ProctorEvent."""
    event, _ = record_proctor_event_with_outcome(
        db=db,
        session_id=session_id,
        event_type=event_type,
        suspicion_points=suspicion_points,
        event_metadata=event_metadata,
    )
    return event


def update_proctor_review(
    db: Session,
    session_id: int,
    reviewer_id: int,
    review_status: ProctorReviewStatus,
    review_notes: Optional[str] = None,
) -> Optional[ExamSession]:
    """Persist human proctor review decision and notes for an exam session."""
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id))
    if not session:
        return None
    session.proctor_review_status = review_status.value
    session.proctor_review_notes = review_notes
    session.proctor_reviewed_by = reviewer_id
    session.proctor_reviewed_at = utc_now()
    db.commit()
    db.refresh(session)
    return session


def get_session_proctor_telemetry(db: Session, session_id: int) -> Dict[str, Any]:
    """
    Compile comprehensive proctoring summary and logs for examiners.
    Students must NEVER be given access to this output.
    """
    session = db.scalar(select(ExamSession).where(ExamSession.id == session_id))
    if not session:
        return {"error": "Session not found"}

    events_stmt = (
        select(ProctorEvent)
        .where(ProctorEvent.session_id == session_id)
        .order_by(desc(ProctorEvent.timestamp))
    )
    events = list(db.scalars(events_stmt).all())

    # Group counts by event_type
    breakdown: Dict[str, int] = {}
    for ev in events:
        ev_str = ev.event_type.value if hasattr(ev.event_type, "value") else str(ev.event_type)
        breakdown[ev_str] = breakdown.get(ev_str, 0) + 1

    return {
        "session_id": session.id,
        "exam_id": session.exam_id,
        "student_id": session.student_id,
        "session_status": session.status.value if hasattr(session.status, "value") else str(session.status),
        "suspicion_score": session.suspicion_score,
        "proctor_warning_counts": dict(session.proctor_warning_counts or {}),
        "termination_reason": session.termination_reason,
        "terminated_activity": session.terminated_activity,
        "consent_accepted_at": session.consent_accepted_at.isoformat() if session.consent_accepted_at else None,
        "precheck_metadata": session.precheck_metadata,
        "proctor_review_status": session.proctor_review_status,
        "proctor_review_notes": session.proctor_review_notes,
        "proctor_reviewed_by": session.proctor_reviewed_by,
        "proctor_reviewed_at": session.proctor_reviewed_at.isoformat() if session.proctor_reviewed_at else None,
        "total_events": len(events),
        "events_breakdown": breakdown,
        "events": [
            {
                "id": ev.id,
                "event_type": ev.event_type.value if hasattr(ev.event_type, "value") else str(ev.event_type),
                "suspicion_points": ev.suspicion_points,
                "timestamp": ev.timestamp.isoformat(),
                "question_id": (ev.event_metadata or {}).get("question_id"),
                "metadata": ev.event_metadata,
            }
            for ev in events
        ],
    }

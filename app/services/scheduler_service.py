import logging
from datetime import datetime, timezone
from typing import Optional
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.jobstores.base import JobLookupError
from sqlalchemy import select

logger = logging.getLogger("exam_scheduler")

_scheduler: Optional[BackgroundScheduler] = None
_session_factory = None


def set_db_session_factory(factory) -> None:
    """Set the database sessionmaker for background scheduler workers (e.g. in test suite)."""
    global _session_factory
    _session_factory = factory


def get_db_session():
    """Obtain a database session using configured factory or default SessionLocal.
    If FastAPI dependency overrides are present (e.g. in a TestClient / pytest context),
    binds to the active connection so transactions remain coherent.
    """
    try:
        from app.main import app
        from app.database.session import get_db
        if app.dependency_overrides and get_db in app.dependency_overrides:
            override = app.dependency_overrides[get_db]
            res = override()
            test_sess = next(res) if hasattr(res, "__next__") else (res() if callable(res) else res)
            if hasattr(test_sess, "get_bind"):
                bind = test_sess.get_bind()
                if _session_factory is not None:
                    return _session_factory(bind=bind)
                from app.database.session import SessionLocal
                return SessionLocal(bind=bind)
    except Exception as e:
        logger.debug(f"Could not use dependency override session: {e}")

    if _session_factory is not None:
        return _session_factory()
    from app.database.session import SessionLocal
    return SessionLocal()


def get_scheduler() -> BackgroundScheduler:
    """Return the global BackgroundScheduler instance."""
    global _scheduler
    if _scheduler is None:
        _scheduler = BackgroundScheduler(timezone="UTC")
    return _scheduler


def start_scheduler() -> None:
    """Start the background scheduler if not already running."""
    scheduler = get_scheduler()
    if not scheduler.running:
        scheduler.start()
        logger.info("APScheduler examination session engine started.")


def stop_scheduler() -> None:
    """Shutdown the background scheduler gracefully."""
    global _scheduler
    if _scheduler is not None and _scheduler.running:
        _scheduler.shutdown(wait=False)
        logger.info("APScheduler examination session engine stopped.")
        _scheduler = None


def schedule_session_auto_submission(session_id: int, run_at: datetime) -> None:
    """
    Schedule an automatic examination submission job at session expiry timestamp.
    Idempotent: replaces any previously scheduled job for the same session.
    """
    scheduler = get_scheduler()
    if not scheduler.running:
        scheduler.start()

    if run_at.tzinfo is None:
        run_at = run_at.replace(tzinfo=timezone.utc)

    job_id = f"auto_submit_session_{session_id}"
    scheduler.add_job(
        func=_run_auto_submission_job,
        trigger="date",
        run_date=run_at,
        args=[session_id],
        id=job_id,
        replace_existing=True,
        misfire_grace_time=3600,  # 1 hour grace time in case process restarted late
    )
    logger.info(f"Scheduled auto-submission for session {session_id} at {run_at.isoformat()}")


def cancel_session_job(session_id: int) -> None:
    """Cancel a scheduled auto-submission job if active."""
    scheduler = get_scheduler()
    job_id = f"auto_submit_session_{session_id}"
    try:
        scheduler.remove_job(job_id)
        logger.info(f"Cancelled auto-submission job for session {session_id}")
    except (JobLookupError, Exception):
        pass


def _run_auto_submission_job(session_id: int) -> None:
    """Worker function executed by APScheduler on session expiry."""
    from app.services.submission_service import submit_exam_session

    try:
        db = get_db_session()
    except Exception as e:
        logger.error(f"Cannot acquire DB session for auto-submission of session {session_id}: {e}")
        return

    try:
        submit_exam_session(db=db, session_id=session_id, is_auto=True)
        logger.info(f"Auto-submission executed successfully for session {session_id}")
    except Exception as exc:
        logger.error(f"Error during auto-submission for session {session_id}: {exc}")
    finally:
        db.close()


def restore_scheduled_sessions() -> None:
    """
    Restart recovery mechanism:
    Scans the database for active in-progress sessions.
    - If expired during downtime: immediately executes auto-submission.
    - If still active: schedules the auto-submission job at expires_at.
    """
    from app.models.session import ExamSession
    from app.models.enums import ExamSessionStatus
    from app.services.submission_service import submit_exam_session

    try:
        db = get_db_session()
    except Exception as e:
        logger.warning(f"Could not connect to database on startup for session restore: {e}")
        return
    try:
        now = datetime.now(timezone.utc)
        stmt = select(ExamSession).where(ExamSession.status == ExamSessionStatus.IN_PROGRESS)
        in_progress_sessions = list(db.scalars(stmt).all())

        for session in in_progress_sessions:
            if not session.expires_at:
                continue
            
            exp_time = session.expires_at
            if exp_time.tzinfo is None:
                exp_time = exp_time.replace(tzinfo=timezone.utc)

            if exp_time <= now:
                # Session expired while server was offline
                try:
                    submit_exam_session(db=db, session_id=session.id, is_auto=True)
                    logger.info(f"Downtime recovery: Auto-submitted expired session {session.id}")
                except Exception as e:
                    logger.error(f"Failed to auto-submit session {session.id} on restart: {e}")
            else:
                # Reschedule timer
                schedule_session_auto_submission(session.id, exp_time)
                logger.info(f"Downtime recovery: Rescheduled timer for session {session.id} to {exp_time.isoformat()}")

    except Exception as e:
        logger.warning(f"Session restoration skipped or failed (may be initial DB setup): {e}")
    finally:
        db.close()

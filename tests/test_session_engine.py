import time
from datetime import datetime, timezone, timedelta
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.user import User
from app.models.exam import Exam
from app.models.session import ExamSession
from app.models.enums import UserRole, ExamSessionStatus
from app.auth.security import get_password_hash
from app.auth.jwt import create_access_token, create_exam_session_token
from app.services.scheduler_service import restore_scheduled_sessions, schedule_session_auto_submission, get_scheduler


@pytest.fixture
def active_published_exam(client: TestClient, examiner_token: str) -> int:
    """Create a published exam active right now for 60 minutes."""
    headers = {"Authorization": f"Bearer {examiner_token}"}
    subject = "Operating Systems"

    # Create 3 questions
    for i in range(3):
        client.post(
            "/questions",
            json={
                "subject": subject,
                "question_text": f"OS Question {i+1}",
                "question_type": "mcq",
                "difficulty": "medium",
                "marks": 2.0,
                "options": [
                    {"option_text": f"Option A {i}", "is_correct": True},
                    {"option_text": f"Option B {i}", "is_correct": False},
                ],
            },
            headers=headers,
        )

    now = datetime.now(timezone.utc)
    exam_payload = {
        "title": "Operating Systems Midterm",
        "subject": subject,
        "duration": 45,
        "total_questions": 3,
        "start_time": (now - timedelta(minutes=10)).isoformat(),
        "end_time": (now + timedelta(hours=2)).isoformat(),
        "is_published": True,
    }
    res = client.post("/exams", json=exam_payload, headers=headers)
    assert res.status_code == 201
    return res.json()["id"]


@pytest.fixture
def future_published_exam(client: TestClient, examiner_token: str) -> int:
    """Create an exam that starts tomorrow."""
    headers = {"Authorization": f"Bearer {examiner_token}"}
    now = datetime.now(timezone.utc)
    exam_payload = {
        "title": "Future Exam",
        "subject": "Physics",
        "duration": 60,
        "total_questions": 0,
        "start_time": (now + timedelta(days=1)).isoformat(),
        "end_time": (now + timedelta(days=1, hours=3)).isoformat(),
        "is_published": True,
    }
    res = client.post("/exams", json=exam_payload, headers=headers)
    assert res.status_code == 201
    return res.json()["id"]


@pytest.fixture
def expired_published_exam(client: TestClient, examiner_token: str) -> int:
    """Create an exam whose window already passed."""
    headers = {"Authorization": f"Bearer {examiner_token}"}
    now = datetime.now(timezone.utc)
    exam_payload = {
        "title": "Expired Exam",
        "subject": "History",
        "duration": 30,
        "total_questions": 0,
        "start_time": (now - timedelta(hours=3)).isoformat(),
        "end_time": (now - timedelta(hours=1)).isoformat(),
        "is_published": True,
    }
    res = client.post("/exams", json=exam_payload, headers=headers)
    assert res.status_code == 201
    return res.json()["id"]


@pytest.fixture
def unpublished_exam(client: TestClient, examiner_token: str) -> int:
    """Create an unpublished exam."""
    headers = {"Authorization": f"Bearer {examiner_token}"}
    now = datetime.now(timezone.utc)
    exam_payload = {
        "title": "Draft Exam",
        "subject": "Art",
        "duration": 30,
        "total_questions": 0,
        "start_time": (now - timedelta(minutes=10)).isoformat(),
        "end_time": (now + timedelta(hours=1)).isoformat(),
        "is_published": False,
    }
    res = client.post("/exams", json=exam_payload, headers=headers)
    assert res.status_code == 201
    return res.json()["id"]


class TestTimedExaminationSessionEngine:
    """Suite testing session start, tokens, status calculation, auto-submission and recovery."""

    def test_valid_exam_start(self, client: TestClient, student_token: str, active_published_exam: int):
        """Verify student can start an active exam, receive session details, paper, and exam-session JWT."""
        headers = {"Authorization": f"Bearer {student_token}"}
        exam_id = active_published_exam

        res = client.post(f"/exams/{exam_id}/start", headers=headers)
        assert res.status_code == 200
        data = res.json()

        assert data["exam_id"] == exam_id
        assert data["session_id"] > 0
        assert data["session_status"] == "in_progress"
        assert data["submission_status"] == "not_submitted"
        assert data["remaining_seconds"] > 0
        assert "session_token" in data
        assert data["paper"] is not None
        assert len(data["paper"]["questions"]) == 3

    def test_exam_start_unauthorized_access(
        self, client: TestClient, examiner_token: str, admin_token: str, active_published_exam: int
    ):
        """Verify examiners and administrators cannot start examination sessions as students."""
        exam_id = active_published_exam

        # Examiner rejected with 403
        res_ex = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {examiner_token}"})
        assert res_ex.status_code == 403

        # Admin rejected with 403
        res_ad = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {admin_token}"})
        assert res_ad.status_code == 403

        # Anonymous rejected with 401
        res_anon = client.post(f"/exams/{exam_id}/start")
        assert res_anon.status_code == 401

    def test_exam_start_unpublished_exam(self, client: TestClient, student_token: str, unpublished_exam: int):
        """Verify starting an unpublished exam returns HTTP 400."""
        headers = {"Authorization": f"Bearer {student_token}"}
        res = client.post(f"/exams/{unpublished_exam}/start", headers=headers)
        assert res.status_code == 400
        assert "not published" in res.json()["detail"].lower()

    def test_exam_start_outside_exam_window(
        self, client: TestClient, student_token: str, future_published_exam: int, expired_published_exam: int
    ):
        """Verify starting an exam before it starts or after it ends returns HTTP 400."""
        headers = {"Authorization": f"Bearer {student_token}"}

        # Future exam -> 400
        res_fut = client.post(f"/exams/{future_published_exam}/start", headers=headers)
        assert res_fut.status_code == 400
        assert "not started yet" in res_fut.json()["detail"].lower()

        # Expired exam window -> 400
        res_exp = client.post(f"/exams/{expired_published_exam}/start", headers=headers)
        assert res_exp.status_code == 400
        assert "already closed" in res_exp.json()["detail"].lower()

    def test_repeated_start_without_timer_reset(
        self, client: TestClient, student_token: str, active_published_exam: int
    ):
        """Verify repeated calls to POST /start return existing session and NEVER reset timer."""
        headers = {"Authorization": f"Bearer {student_token}"}
        exam_id = active_published_exam

        # First start
        res1 = client.post(f"/exams/{exam_id}/start", headers=headers)
        assert res1.status_code == 200
        data1 = res1.json()

        session_id_1 = data1["session_id"]
        started_at_1 = data1["started_at"]
        expires_at_1 = data1["expires_at"]

        # Second start
        res2 = client.post(f"/exams/{exam_id}/start", headers=headers)
        assert res2.status_code == 200
        data2 = res2.json()

        assert data2["session_id"] == session_id_1
        assert data2["started_at"] == started_at_1
        assert data2["expires_at"] == expires_at_1

    def test_concurrent_start_requests_safe(
        self, client: TestClient, student_token: str, active_published_exam: int, db_session: Session
    ):
        """Verify multiple fast start calls do not create duplicate sessions in the database."""
        headers = {"Authorization": f"Bearer {student_token}"}
        exam_id = active_published_exam

        res1 = client.post(f"/exams/{exam_id}/start", headers=headers)
        res2 = client.post(f"/exams/{exam_id}/start", headers=headers)
        res3 = client.post(f"/exams/{exam_id}/start", headers=headers)

        assert res1.status_code == 200
        assert res2.status_code == 200
        assert res3.status_code == 200
        assert res1.json()["session_id"] == res2.json()["session_id"] == res3.json()["session_id"]

        # Directly verify database table has exactly 1 session
        sessions = list(
            db_session.scalars(
                select(ExamSession).where(ExamSession.exam_id == exam_id)
            ).all()
        )
        assert len(sessions) == 1

    def test_invalid_and_expired_session_tokens(
        self, client: TestClient, student_token: str, student_user: User, active_published_exam: int
    ):
        """Verify rejection of invalid, expired, and mismatched exam session tokens."""
        exam_id = active_published_exam
        # Start to get valid session
        res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        session_id = res.json()["session_id"]

        # 1. Invalid / malformed token
        res_malformed = client.get(
            f"/exams/{exam_id}/session/status",
            headers={"Authorization": "Bearer not-a-valid-jwt-token"},
        )
        assert res_malformed.status_code == 401

        # 2. Expired session token
        expired_jwt = create_exam_session_token(
            student_id=student_user.id,
            exam_id=exam_id,
            session_id=session_id,
            expires_at=datetime.now(timezone.utc) - timedelta(minutes=5),
        )
        res_expired = client.get(
            f"/exams/{exam_id}/session/status",
            headers={"Authorization": f"Bearer {expired_jwt}"},
        )
        assert res_expired.status_code == 401
        assert "expired" in res_expired.json()["detail"].lower()

        # 3. Token with mismatched exam_id
        mismatched_exam_jwt = create_exam_session_token(
            student_id=student_user.id,
            exam_id=9999,  # different exam
            session_id=session_id,
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=30),
        )
        res_mismatch = client.get(
            f"/exams/{exam_id}/session/status",
            headers={"Authorization": f"Bearer {mismatched_exam_jwt}"},
        )
        assert res_mismatch.status_code == 403

    def test_server_side_timer_calculation(
        self, client: TestClient, student_token: str, active_published_exam: int
    ):
        """Verify remaining time is calculated using server time only."""
        exam_id = active_published_exam
        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        data = start_res.json()
        session_token = data["session_token"]

        status_res = client.get(
            f"/exams/{exam_id}/session/status",
            headers={"Authorization": f"Bearer {session_token}"},
        )
        assert status_res.status_code == 200
        status_data = status_res.json()

        assert "server_time" in status_data
        assert "remaining_seconds" in status_data
        # Duration is 45 minutes = 2700 seconds
        assert 2600 <= status_data["remaining_seconds"] <= 2700
        assert status_data["session_status"] == "in_progress"

    def test_expired_session_independent_rejection_and_auto_submission(
        self, client: TestClient, student_token: str, student_user: User, active_published_exam: int, db_session: Session
    ):
        """
        Verify that once expires_at has passed in server time, the session is rejected
        and auto-submitted even without manual submit.
        """
        exam_id = active_published_exam
        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        session_id = start_res.json()["session_id"]
        session_token = start_res.json()["session_token"]

        # Manually alter expires_at in database to simulated past timestamp
        db_sess = db_session.scalar(select(ExamSession).where(ExamSession.id == session_id))
        past_time = datetime.now(timezone.utc) - timedelta(seconds=10)
        db_sess.expires_at = past_time
        db_session.commit()

        # Session status query detects expiry and auto-submits
        status_res = client.get(
            f"/exams/{exam_id}/session/status",
            headers={"Authorization": f"Bearer {session_token}"},
        )
        assert status_res.status_code == 200
        status_data = status_res.json()
        assert status_data["remaining_seconds"] == 0
        assert status_data["session_status"] in ("timed_out", "completed")
        assert status_data["submission_status"] == "submitted"

        # Attempting to submit answer to expired session is rejected with HTTP 400
        ans_res = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": 1, "selected_options": [1]},
            headers={"Authorization": f"Bearer {session_token}"},
        )
        assert ans_res.status_code == 400

    def test_scheduler_restart_recovery(
        self, client: TestClient, student_token: str, active_published_exam: int, db_session: Session
    ):
        """
        Verify restart recovery: in-progress session whose expiry elapsed while
        offline is automatically submitted when restore_scheduled_sessions is invoked.
        """
        exam_id = active_published_exam
        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        session_id = start_res.json()["session_id"]

        # Put session into expired state while simulated "offline"
        sess = db_session.scalar(select(ExamSession).where(ExamSession.id == session_id))
        sess.expires_at = datetime.now(timezone.utc) - timedelta(minutes=5)
        sess.status = ExamSessionStatus.IN_PROGRESS
        sess.submission_status = "not_submitted"
        db_session.commit()

        # Invoke restart recovery
        restore_scheduled_sessions()

        # Verify session was recovered and auto-submitted
        db_session.expire_all()
        recovered_sess = db_session.scalar(select(ExamSession).where(ExamSession.id == session_id))
        assert recovered_sess.status == ExamSessionStatus.TIMED_OUT
        assert recovered_sess.submission_status == "submitted"


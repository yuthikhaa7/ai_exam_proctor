import time
from datetime import datetime, timezone, timedelta
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.user import User
from app.models.enums import UserRole, ProctorEventType
from app.models.session import ExamSession, ProctorEvent
from app.services.proctoring_service import record_proctor_event, calculate_session_suspicion_score


@pytest.fixture
def proctor_exam_fixture(client: TestClient, examiner_token: str) -> dict:
    """Fixture creating an exam for proctoring tests."""
    headers = {"Authorization": f"Bearer {examiner_token}"}
    now = datetime.now(timezone.utc)
    exam_payload = {
        "title": "Proctored Final Exam",
        "subject": "Computer Vision",
        "duration": 60,
        "total_questions": 0,
        "start_time": (now - timedelta(minutes=5)).isoformat(),
        "end_time": (now + timedelta(hours=3)).isoformat(),
        "is_published": True,
        "proctoring_settings": {
            "gaze_sensitivity": 0.7,
            "tab_switch_warning_threshold": 2,
            "webcam_required": True,
        },
    }
    res = client.post("/exams", json=exam_payload, headers=headers)
    assert res.status_code == 201
    return res.json()


class TestProctoringEngine:
    def test_record_proctor_event_and_suspicion_score(
        self, client: TestClient, student_token: str, examiner_token: str, proctor_exam_fixture: dict, db_session: Session
    ):
        """Verify candidate can post events and suspicion score updates on ExamSession."""
        exam_id = proctor_exam_fixture["id"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        assert start_res.status_code in (200, 201)
        session_token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        auth_headers = {"Authorization": f"Bearer {session_token}"}

        # 1. Post a tab_switch event
        ev_res1 = client.post(
            f"/exams/{exam_id}/proctor/events",
            json={
                "event_type": "tab_switch",
                "suspicion_points": 15,
                "event_metadata": {"duration_ms": 2500},
            },
            headers=auth_headers,
        )
        assert ev_res1.status_code == 200
        ev_data1 = ev_res1.json()
        assert ev_data1["event_type"] == "tab_switch"
        assert ev_data1["suspicion_points"] == 15

        # Check session suspicion score updated in DB
        sess = db_session.scalar(select(ExamSession).where(ExamSession.id == session_id))
        assert sess.suspicion_score >= 15

        # 2. Duplicate event within deduplication window is skipped
        ev_dup = client.post(
            f"/exams/{exam_id}/proctor/events",
            json={"event_type": "tab_switch", "suspicion_points": 15},
            headers=auth_headers,
        )
        assert ev_dup.status_code == 200
        # Check event count in DB: only 1 event exists
        events = list(db_session.scalars(select(ProctorEvent).where(ProctorEvent.session_id == session_id)).all())
        assert len(events) == 1

        # 3. Post a different event type (e.g. multiple_faces)
        ev_res2 = client.post(
            f"/exams/{exam_id}/proctor/events",
            json={"event_type": "multiple_faces", "suspicion_points": 25, "event_metadata": {"face_count": 2}},
            headers=auth_headers,
        )
        assert ev_res2.status_code == 200
        events_after = list(db_session.scalars(select(ProctorEvent).where(ProctorEvent.session_id == session_id)).all())
        assert len(events_after) == 2

    def test_student_forbidden_from_viewing_proctoring_summary(
        self, client: TestClient, student_token: str, examiner_token: str, proctor_exam_fixture: dict
    ):
        """Verify student receives HTTP 403 when trying to access proctoring analytics / suspicion scores."""
        exam_id = proctor_exam_fixture["id"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        session_id = start_res.json()["session_id"]

        # Student attempts to access summary
        res_student = client.get(
            f"/exams/{exam_id}/sessions/{session_id}/proctor/summary",
            headers={"Authorization": f"Bearer {student_token}"},
        )
        assert res_student.status_code == 403

        # Examiner accesses summary -> 200 OK
        res_examiner = client.get(
            f"/exams/{exam_id}/sessions/{session_id}/proctor/summary",
            headers={"Authorization": f"Bearer {examiner_token}"},
        )
        assert res_examiner.status_code == 200
        summary = res_examiner.json()
        assert "suspicion_score" in summary
        assert "events" in summary
        assert "events_breakdown" in summary

    def test_websocket_heartbeat_and_telemetry(
        self, client: TestClient, student_token: str, proctor_exam_fixture: dict
    ):
        """Verify WebSocket connection, heartbeat ack, and real-time telemetry."""
        exam_id = proctor_exam_fixture["id"]
        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        session_id = start_res.json()["session_id"]
        session_token = start_res.json()["session_token"]

        with client.websocket_connect(f"/ws/proctor/{session_id}?token={session_token}") as ws:
            # 1. First message should be connected ack
            connected_msg = ws.receive_json()
            assert connected_msg["type"] == "connected"
            assert connected_msg["session_id"] == session_id

            # 2. Send heartbeat
            ws.send_json({"type": "heartbeat"})
            hb_ack = ws.receive_json()
            assert hb_ack["type"] == "heartbeat_ack"
            assert hb_ack["status"] == "active"

            # 3. Send event
            ws.send_json({
                "type": "event",
                "event_type": "no_face",
                "metadata": {"duration_seconds": 5},
                "suspicion_points": 10,
            })
            ev_ack = ws.receive_json()
            assert ev_ack["type"] == "event_ack"
            assert ev_ack["event_type"] == "no_face"

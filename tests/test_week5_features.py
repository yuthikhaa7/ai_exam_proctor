from datetime import datetime, timezone, timedelta
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.enums import ExamSessionStatus, ProctorEventType
from app.models.session import ExamSession, GradeAuditLog, ReevaluationRequest, Result, SessionQuestion
from app.services import proctoring_service


@pytest.fixture
def integrity_exam_setup(client: TestClient, examiner_token: str) -> dict:
    """Create a published exam with MCQ + short_answer questions for Week 5 tests."""
    headers = {"Authorization": f"Bearer {examiner_token}"}
    subject = "Distributed Systems"

    q_mcq = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Which consensus algorithm elects a single leader per term?",
            "question_type": "mcq",
            "difficulty": "easy",
            "marks": 2.0,
            "options": [
                {"option_text": "Raft", "is_correct": True},
                {"option_text": "Round Robin", "is_correct": False},
            ],
        },
        headers=headers,
    ).json()

    q_short = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Explain how quorum intersection preserves safety in Raft.",
            "question_type": "short_answer",
            "difficulty": "medium",
            "marks": 5.0,
            "model_answer": "Any two majorities overlap in at least one server carrying the latest committed entry.",
        },
        headers=headers,
    ).json()

    now = datetime.now(timezone.utc)
    exam = client.post(
        "/exams",
        json={
            "title": "Week 5 Integrity & Governance Exam",
            "subject": subject,
            "duration": 60,
            "total_questions": 2,
            "start_time": (now - timedelta(minutes=5)).isoformat(),
            "end_time": (now + timedelta(hours=2)).isoformat(),
            "is_published": True,
            "enable_partial_marking": True,
            "proctoring_settings": {
                "webcam_required": True,
                "clipboard_guard_enabled": True,
                "audio_monitoring_enabled": True,
                "max_warnings_per_activity": 3,
            },
        },
        headers=headers,
    ).json()

    client.post(
        f"/exams/{exam['id']}/questions",
        json={"question_ids": [q_mcq["id"], q_short["id"]]},
        headers=headers,
    )
    return {"exam": exam, "q_mcq": q_mcq, "q_short": q_short}


class TestPrecheckConsentAndBufferedSubmission:
    def test_precheck_status_consent_and_buffered_submit_reconciliation(
        self, client: TestClient, student_token: str, integrity_exam_setup: dict, db_session: Session
    ):
        exam_id = integrity_exam_setup["exam"]["id"]
        q_mcq = integrity_exam_setup["q_mcq"]
        q_short = integrity_exam_setup["q_short"]
        st_headers = {"Authorization": f"Bearer {student_token}"}

        # Before starting: precheck status reports no active session
        pre0 = client.get(f"/exams/{exam_id}/precheck-status", headers=st_headers)
        assert pre0.status_code == 200
        assert pre0.json()["has_session"] is False

        # Start exam with consent + precheck metadata
        start_res = client.post(
            f"/exams/{exam_id}/start",
            json={
                "consent_accepted": True,
                "precheck_metadata": {
                    "camera_status": "ready",
                    "mic_status": "ready",
                    "api_latency_ms": 12,
                    "liveness_verified": True,
                    "liveness_method": "frame_delta_motion",
                },
            },
            headers=st_headers,
        )
        assert start_res.status_code == 200
        start_data = start_res.json()
        assert start_data["consent_accepted_at"] is not None
        assert start_data["proctor_warning_counts"] == {}
        session_id = start_data["session_id"]
        sess_headers = {"Authorization": f"Bearer {start_data['session_token']}"}

        # Precheck status on reload reflects existing session & consent
        pre1 = client.get(f"/exams/{exam_id}/precheck-status", headers=st_headers)
        assert pre1.status_code == 200
        assert pre1.json()["has_session"] is True
        assert pre1.json()["consent_accepted"] is True

        # Submit with buffered offline drafts & time_spent_seconds
        correct_opt_id = [o["id"] for o in q_mcq["options"] if o["is_correct"]][0]
        now_iso = datetime.now(timezone.utc).isoformat()
        sub_res = client.post(
            f"/exams/{exam_id}/submit",
            json={
                "client_submitted_at": now_iso,
                "buffered_answers": [
                    {
                        "question_id": q_mcq["id"],
                        "selected_options": [correct_opt_id],
                        "client_timestamp": now_iso,
                        "time_spent_seconds": 25,
                    },
                    {
                        "question_id": q_short["id"],
                        "answer_text": "Two majorities overlap in at least one server with latest committed entry.",
                        "client_timestamp": now_iso,
                        "time_spent_seconds": 40,
                    },
                ],
            },
            headers=sess_headers,
        )
        assert sub_res.status_code == 200
        assert sub_res.json()["objective_score"] == 2.0

        sq_mcq = db_session.scalar(
            select(SessionQuestion).where(
                SessionQuestion.session_id == session_id,
                SessionQuestion.question_id == q_mcq["id"],
            )
        )
        assert sq_mcq.time_spent_seconds == 25


class TestPerActivityThreeWarningTermination:
    def test_independent_per_activity_counts_and_reload_persistence(
        self, client: TestClient, student_token: str, integrity_exam_setup: dict, monkeypatch
    ):
        """Mixed counts (<3 per activity) persist across reloads and do NOT terminate the session."""
        monkeypatch.setattr(proctoring_service, "DEDUPLICATION_WINDOW_SECONDS", 0.0)

        exam_id = integrity_exam_setup["exam"]["id"]
        q_mcq = integrity_exam_setup["q_mcq"]
        st_headers = {"Authorization": f"Bearer {student_token}"}

        start_res = client.post(f"/exams/{exam_id}/start", headers=st_headers)
        session_token = start_res.json()["session_token"]
        sess_headers = {"Authorization": f"Bearer {session_token}"}

        # 2 tab_switch, 2 gaze_away (alias), 1 window_blur, 1 fullscreen_exit (alias), 1 audio_anomaly (alias)
        events = [
            "tab_switch",
            "tab_switch",
            "gaze_away",
            "gaze_away",
            "window_blur",
            "fullscreen_exit",
            "audio_anomaly",
        ]
        for ev_type in events:
            res = client.post(
                f"/exams/{exam_id}/proctor/events",
                json={"event_type": ev_type, "question_id": q_mcq["id"], "suspicion_points": 5},
                headers=sess_headers,
            )
            assert res.status_code == 200
            data = res.json()
            assert data["session_terminated"] is False
            assert data["session_status"] == "in_progress"

        # Verify persisted counts survive reload (/session/status and /start)
        status_res = client.get(f"/exams/{exam_id}/session/status", headers=sess_headers)
        assert status_res.status_code == 200
        counts = status_res.json()["proctor_warning_counts"]
        assert counts["tab_switch"] == 2
        assert counts["gaze_deviation"] == 2
        assert counts["window_blur"] == 1
        assert counts["full_screen_exit"] == 1
        assert counts["voice_detected"] == 1
        assert status_res.json()["session_status"] == "in_progress"

        reload_start = client.post(f"/exams/{exam_id}/start", headers=st_headers)
        assert reload_start.status_code == 200
        assert reload_start.json()["proctor_warning_counts"]["tab_switch"] == 2

    def test_three_warnings_same_activity_auto_terminates_http_and_stops_answering(
        self, client: TestClient, student_token: str, examiner_token: str, integrity_exam_setup: dict, monkeypatch
    ):
        """3 warnings for a single activity auto-terminates session, preserves drafts, and blocks further answers."""
        monkeypatch.setattr(proctoring_service, "DEDUPLICATION_WINDOW_SECONDS", 0.0)

        exam_id = integrity_exam_setup["exam"]["id"]
        q_mcq = integrity_exam_setup["q_mcq"]
        q_short = integrity_exam_setup["q_short"]
        st_headers = {"Authorization": f"Bearer {student_token}"}
        ex_headers = {"Authorization": f"Bearer {examiner_token}"}

        start_res = client.post(f"/exams/{exam_id}/start", headers=st_headers)
        session_id = start_res.json()["session_id"]
        session_token = start_res.json()["session_token"]
        sess_headers = {"Authorization": f"Bearer {session_token}"}

        # Save a draft answer before hitting warning 3
        correct_opt_id = [o["id"] for o in q_mcq["options"] if o["is_correct"]][0]
        save_res = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_mcq["id"], "selected_options": [correct_opt_id]},
            headers=sess_headers,
        )
        assert save_res.status_code == 200

        # Warning 1 and 2 on no_face
        for expected_cnt in (1, 2):
            w = client.post(
                f"/exams/{exam_id}/proctor/events",
                json={"event_type": "no_face", "question_id": q_short["id"]},
                headers=sess_headers,
            )
            assert w.status_code == 200
            assert w.json()["warning_count"] == expected_cnt
            assert w.json()["session_terminated"] is False

        # Warning 3 on no_face -> Auto-Terminate!
        w3 = client.post(
            f"/exams/{exam_id}/proctor/events",
            json={"event_type": "no_face", "question_id": q_short["id"]},
            headers=sess_headers,
        )
        assert w3.status_code == 200
        w3_data = w3.json()
        assert w3_data["warning_count"] == 3
        assert w3_data["session_terminated"] is True
        assert w3_data["session_status"] == "terminated"
        assert w3_data["termination_reason"] == "proctor_threshold_exceeded"
        assert w3_data["terminated_activity"] == "no_face"

        # Further answering and telemetry are rejected
        blocked_ans = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_short["id"], "answer_text": "Too late"},
            headers=sess_headers,
        )
        assert blocked_ans.status_code == 400

        blocked_ev = client.post(
            f"/exams/{exam_id}/proctor/events",
            json={"event_type": "tab_switch"},
            headers=sess_headers,
        )
        assert blocked_ev.status_code == 400

        # Reload state persists terminated status and saved objective score
        precheck_after = client.get(f"/exams/{exam_id}/precheck-status", headers=st_headers)
        assert precheck_after.status_code == 200
        assert precheck_after.json()["session_status"] == "terminated"
        assert precheck_after.json()["terminated_activity"] == "no_face"

        summary_res = client.get(
            f"/exams/{exam_id}/sessions/{session_id}/proctor/summary",
            headers=ex_headers,
        )
        assert summary_res.status_code == 200
        assert summary_res.json()["terminated_activity"] == "no_face"
        assert summary_res.json()["events"][0]["question_id"] == q_short["id"]

    def test_websocket_three_warning_auto_termination(
        self, client: TestClient, student_token: str, integrity_exam_setup: dict, monkeypatch
    ):
        """3 warnings sent over WebSocket emit event_ack and session_terminated."""
        monkeypatch.setattr(proctoring_service, "DEDUPLICATION_WINDOW_SECONDS", 0.0)

        exam_id = integrity_exam_setup["exam"]["id"]
        q_short = integrity_exam_setup["q_short"]
        st_headers = {"Authorization": f"Bearer {student_token}"}

        start_res = client.post(f"/exams/{exam_id}/start", headers=st_headers)
        session_id = start_res.json()["session_id"]
        session_token = start_res.json()["session_token"]

        with client.websocket_connect(f"/ws/proctor/{session_id}?token={session_token}") as ws:
            conn = ws.receive_json()
            assert conn["type"] == "connected"

            for idx in (1, 2):
                ws.send_json({
                    "type": "event",
                    "event_type": "multiple_faces",
                    "question_id": q_short["id"],
                    "metadata": {"face_count": 2},
                })
                ack = ws.receive_json()
                assert ack["type"] == "event_ack"
                assert ack["warning_count"] == idx
                assert ack["session_terminated"] is False

            ws.send_json({
                "type": "event",
                "event_type": "multiple_faces",
                "question_id": q_short["id"],
                "metadata": {"face_count": 2},
            })
            ack3 = ws.receive_json()
            assert ack3["type"] == "event_ack"
            assert ack3["warning_count"] == 3
            assert ack3["session_terminated"] is True

            term_msg = ws.receive_json()
            assert term_msg["type"] == "session_terminated"
            assert term_msg["activity_type"] == "multiple_faces"
            assert term_msg["termination_reason"] == "proctor_threshold_exceeded"


class TestGradingRubricsAuditAnalyticsAndAppeals:
    def test_ai_rubrics_audit_trail_analytics_and_publication_gated_appeals(
        self, client: TestClient, student_token: str, examiner_token: str, integrity_exam_setup: dict
    ):
        exam_id = integrity_exam_setup["exam"]["id"]
        q_mcq = integrity_exam_setup["q_mcq"]
        q_short = integrity_exam_setup["q_short"]
        st_headers = {"Authorization": f"Bearer {student_token}"}
        ex_headers = {"Authorization": f"Bearer {examiner_token}"}

        start_res = client.post(f"/exams/{exam_id}/start", headers=st_headers)
        session_id = start_res.json()["session_id"]
        sess_headers = {"Authorization": f"Bearer {start_res.json()['session_token']}"}

        # Answer both questions and submit
        correct_opt = [o["id"] for o in q_mcq["options"] if o["is_correct"]][0]
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_mcq["id"], "selected_options": [correct_opt], "time_spent_seconds": 15},
            headers=sess_headers,
        )
        client.post(
            f"/exams/{exam_id}/answers",
            json={
                "question_id": q_short["id"],
                "answer_text": "Two majorities overlap in at least one server.",
                "time_spent_seconds": 35,
            },
            headers=sess_headers,
        )
        client.post(f"/exams/{exam_id}/submit", headers=sess_headers)

        # AI evaluation produces ai_rubric_scores
        ai_res = client.post(f"/grading/sessions/{session_id}/evaluate-subjective", headers=ex_headers)
        assert ai_res.status_code == 200

        queue = client.get(f"/grading/queue?exam_id={exam_id}", headers=ex_headers).json()
        assert len(queue) == 1
        assert queue[0]["ai_rubric_scores"] is not None
        assert "concept" in queue[0]["ai_rubric_scores"]
        assert "rationale" in queue[0]["ai_rubric_scores"]

        # Examiner grades with rubric_scores, diagram_annotations, and reason -> creates GradeAuditLog
        g_res = client.post(
            f"/grading/sessions/{session_id}/questions/{q_short['id']}/grade",
            json={
                "marks_awarded": 4.0,
                "feedback": "Good quorum explanation.",
                "finalize": True,
                "rubric_scores": {"concept": 1.75, "methodology": 1.25, "completeness": 1.0},
                "diagram_annotations": {"boxes": [{"id": "b1", "xPct": 10, "yPct": 10, "wPct": 20, "hPct": 20, "color": "amber"}], "pins": []},
                "reason": "Initial rubric review",
            },
            headers=ex_headers,
        )
        assert g_res.status_code == 200
        assert g_res.json()["rubric_scores"]["concept"] == 1.75

        # Human proctor review decision
        rev_res = client.post(
            f"/exams/{exam_id}/sessions/{session_id}/proctor/review",
            json={"review_status": "cleared", "review_notes": "Clean session verified."},
            headers=ex_headers,
        )
        assert rev_res.status_code == 200
        assert rev_res.json()["proctor_review_status"] == "cleared"

        # Analytics diagnostics
        analytics = client.get(f"/exams/{exam_id}/analytics", headers=ex_headers)
        assert analytics.status_code == 200
        a_data = analytics.json()
        assert a_data["session_counts"]["submitted"] == 1
        assert a_data["cohort_distribution"]["percentiles"]["p50"] is not None
        assert len(a_data["question_diagnostics"]) == 2

        # Appeal BEFORE publication is rejected
        pre_appeal = client.post(
            f"/exams/{exam_id}/sessions/{session_id}/reevaluations",
            json={"question_id": q_short["id"], "reason": "Requesting partial mark review"},
            headers=st_headers,
        )
        assert pre_appeal.status_code == 400

        # Publish results -> Appeal succeeds -> Examiner resolves appeal -> Audit trail logs both
        pub = client.post(f"/exams/{exam_id}/publish-results", headers=ex_headers)
        assert pub.status_code == 200

        appeal = client.post(
            f"/exams/{exam_id}/sessions/{session_id}/reevaluations",
            json={"question_id": q_short["id"], "reason": "Included majority intersection detail"},
            headers=st_headers,
        )
        assert appeal.status_code == 201
        req_id = appeal.json()["id"]

        resolve = client.post(
            f"/grading/reevaluations/{req_id}/resolve",
            json={
                "action": "approve",
                "new_marks": 4.5,
                "new_feedback": "Awarded +0.5 on re-evaluation.",
                "resolution_notes": "Confirmed quorum safety reasoning.",
            },
            headers=ex_headers,
        )
        assert resolve.status_code == 200
        assert resolve.json()["status"] == "approved"

        audit = client.get(f"/grading/sessions/{session_id}/audit-trail", headers=st_headers)
        assert audit.status_code == 200
        audit_logs = audit.json()
        assert len(audit_logs) >= 2
        assert audit_logs[0]["action"] == "reevaluation_approved"
        assert audit_logs[0]["old_marks"] == 4.0
        assert audit_logs[0]["new_marks"] == 4.5

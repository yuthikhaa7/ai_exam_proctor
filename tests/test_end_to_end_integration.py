import io
from datetime import datetime, timezone, timedelta
from PIL import Image
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.enums import UserRole
from app.models.session import ExamSession, Result, ProctorEvent


def create_test_image(color=(255, 255, 255), size=(100, 100)) -> bytes:
    img = Image.new("RGB", size, color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class TestEndToEndPlatformIntegration:
    """Complete 10-step platform integration testing candidate, examiner, proctoring, and grading pipelines."""

    def test_full_platform_lifecycle(
        self, client: TestClient, db_session: Session
    ):
        # -------------------------------------------------------------
        # STEP 1: Registration and Authentication
        # -------------------------------------------------------------
        # 1.1 Register student
        reg_res = client.post(
            "/auth/register",
            json={
                "name": "Integration Candidate",
                "email": "candidate.e2e@example.com",
                "password": "Password12345!",
            },
        )
        assert reg_res.status_code == 201
        student_id = reg_res.json()["id"]

        login_st = client.post(
            "/auth/login",
            json={"email": "candidate.e2e@example.com", "password": "Password12345!"},
        )
        assert login_st.status_code == 200
        student_token = login_st.json()["access_token"]
        headers_student = {"Authorization": f"Bearer {student_token}"}

        # 1.2 Provision examiner
        prov_res = client.post(
            "/auth/provision",
            json={
                "name": "Dr. Chief Examiner",
                "email": "examiner.e2e@example.com",
                "password": "ExaminerPassword123!",
                "role": "examiner",
                "bootstrap_secret": "super-secret-admin-provision-key-change-in-production",
            },
        )
        assert prov_res.status_code == 201

        login_ex = client.post(
            "/auth/login",
            json={"email": "examiner.e2e@example.com", "password": "ExaminerPassword123!"},
        )
        assert login_ex.status_code == 200
        examiner_token = login_ex.json()["access_token"]
        headers_examiner = {"Authorization": f"Bearer {examiner_token}"}

        # -------------------------------------------------------------
        # STEP 2: Question Bank Authoring
        # -------------------------------------------------------------
        subject = "Distributed Computing"

        # Q1: Single MCQ (2.0 marks, -0.5 negative)
        q1_res = client.post(
            "/questions",
            json={
                "subject": subject,
                "question_text": "What does the CAP theorem state is impossible to achieve simultaneously?",
                "question_type": "mcq",
                "difficulty": "easy",
                "marks": 2.0,
                "negative_marks": 0.5,
                "options": [
                    {"option_text": "Consistency, Availability, and Partition tolerance", "is_correct": True},
                    {"option_text": "Latency, Throughput, and Durability", "is_correct": False},
                    {"option_text": "Atomicity, Isolation, and Security", "is_correct": False},
                ],
            },
            headers=headers_examiner,
        )
        assert q1_res.status_code == 201
        q1 = q1_res.json()

        # Q2: Multi-select with partial marking (3.0 marks, 3 correct options: 2, 4, 6)
        q2_res = client.post(
            "/questions",
            json={
                "subject": subject,
                "question_text": "Select all even numbers in the list:",
                "question_type": "multi_select",
                "difficulty": "medium",
                "marks": 3.0,
                "negative_marks": 1.0,
                "options": [
                    {"option_text": "2", "is_correct": True},
                    {"option_text": "3", "is_correct": False},
                    {"option_text": "4", "is_correct": True},
                    {"option_text": "6", "is_correct": True},
                ],
            },
            headers=headers_examiner,
        )
        assert q2_res.status_code == 201
        q2 = q2_res.json()

        # Q3: Short answer subjective (5.0 marks)
        q3_res = client.post(
            "/questions",
            json={
                "subject": subject,
                "question_text": "Explain the role of a Raft leader in log replication.",
                "question_type": "short_answer",
                "difficulty": "medium",
                "marks": 5.0,
                "model_answer": "The leader accepts log entries from clients, appends them to its log, and replicates them to follower nodes before committing.",
            },
            headers=headers_examiner,
        )
        assert q3_res.status_code == 201
        q3 = q3_res.json()

        # Q4: Image upload diagram (5.0 marks)
        q4_res = client.post(
            "/questions",
            json={
                "subject": subject,
                "question_text": "Draw an architectural diagram of client-server RPC communication.",
                "question_type": "image_upload",
                "difficulty": "hard",
                "marks": 5.0,
                "model_answer": "Client stub marshals request over network to server stub which unmarshals and executes.",
            },
            headers=headers_examiner,
        )
        assert q4_res.status_code == 201
        q4 = q4_res.json()

        # -------------------------------------------------------------
        # STEP 3: Examination Configuration
        # -------------------------------------------------------------
        now = datetime.now(timezone.utc)
        exam_res = client.post(
            "/exams",
            json={
                "title": "Distributed Systems E2E Final",
                "subject": subject,
                "duration": 90,
                "total_questions": 4,
                "start_time": (now - timedelta(minutes=10)).isoformat(),
                "end_time": (now + timedelta(hours=4)).isoformat(),
                "randomize_questions": False,
                "enable_negative_marking": True,
                "enable_partial_marking": True,
                "is_published": True,
                "proctoring_settings": {
                    "gaze_sensitivity": 0.6,
                    "tab_switch_warning_threshold": 3,
                    "webcam_required": True,
                },
            },
            headers=headers_examiner,
        )
        assert exam_res.status_code == 201
        exam_id = exam_res.json()["id"]

        # Link all 4 questions
        client.post(
            f"/exams/{exam_id}/questions",
            json={"question_ids": [q1["id"], q2["id"], q3["id"], q4["id"]]},
            headers=headers_examiner,
        )

        # -------------------------------------------------------------
        # STEP 4: Student Exam Discovery & Start
        # -------------------------------------------------------------
        avail_exams = client.get("/exams", headers=headers_student).json()
        assert any(e["id"] == exam_id for e in avail_exams)

        start_res = client.post(f"/exams/{exam_id}/start", headers=headers_student)
        assert start_res.status_code in (200, 201)
        session_data = start_res.json()
        session_id = session_data["session_id"]
        session_token = session_data["session_token"]
        headers_session = {"Authorization": f"Bearer {session_token}"}

        # Verify paper retrieved
        paper_res = client.get(f"/exams/{exam_id}/paper", headers=headers_student)
        assert paper_res.status_code == 200
        assert len(paper_res.json()["questions"]) == 4

        # -------------------------------------------------------------
        # STEP 5: Proctoring WebSocket Communication & Telemetry
        # -------------------------------------------------------------
        with client.websocket_connect(f"/ws/proctor/{session_id}?token={session_token}") as ws:
            conn_ack = ws.receive_json()
            assert conn_ack["type"] == "connected"

            # Heartbeat check
            ws.send_json({"type": "heartbeat"})
            hb = ws.receive_json()
            assert hb["type"] == "heartbeat_ack"

            # Telemetry events
            ws.send_json({"type": "event", "event_type": "tab_switch", "suspicion_points": 15})
            ev_ack1 = ws.receive_json()
            assert ev_ack1["type"] == "event_ack"

            ws.send_json({"type": "event", "event_type": "gaze_deviation", "suspicion_points": 5})
            ev_ack2 = ws.receive_json()
            assert ev_ack2["type"] == "event_ack"

        # -------------------------------------------------------------
        # STEP 6: Answer Answering (MCQ, Multi-select, Short, Image)
        # -------------------------------------------------------------
        # 6.1 Q1 (MCQ): Select correct option
        q1_correct = [o["id"] for o in q1["options"] if o["is_correct"]][0]
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q1["id"], "selected_options": [q1_correct]},
            headers=headers_session,
        )

        # 6.2 Q2 (Multi-select): Select 2 of 3 correct options (2 and 4 out of 2, 4, 6) -> Partial marking: 2/3 * 3.0 = 2.0 marks
        q2_correct = [o["id"] for o in q2["options"] if o["is_correct"]]
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q2["id"], "selected_options": q2_correct[:2]},
            headers=headers_session,
        )

        # 6.3 Q3 (Short Answer): Submit detailed text
        client.post(
            f"/exams/{exam_id}/answers",
            json={
                "question_id": q3["id"],
                "answer_text": "In the Raft protocol, the leader receives log entries from clients, appends them to its local log, replicates entries across followers, and commits once a majority quorum responds.",
            },
            headers=headers_session,
        )

        # 6.4 Q4 (Image Upload): Upload PNG diagram
        img_bytes = create_test_image()
        client.post(
            f"/exams/{exam_id}/answers/{q4['id']}/image",
            files={"file": ("rpc_diagram.png", img_bytes, "image/png")},
            headers=headers_session,
        )

        # Verify saved answers count
        saved_ans = client.get(f"/exams/{exam_id}/answers", headers=headers_session).json()
        assert len(saved_ans) == 4

        # -------------------------------------------------------------
        # STEP 7: Exam Submission & Auto Objective Evaluation
        # -------------------------------------------------------------
        submit_res = client.post(f"/exams/{exam_id}/submit", headers=headers_session)
        assert submit_res.status_code == 200
        sub_data = submit_res.json()
        assert sub_data["submission_status"] == "submitted"
        # Objective score: Q1 (2.0) + Q2 partial (2.0) = 4.0
        assert sub_data["objective_score"] == 4.0

        # Idempotent repeated submission check
        sub_repeat = client.post(f"/exams/{exam_id}/submit", headers=headers_session)
        assert sub_repeat.status_code == 200
        assert sub_repeat.json()["objective_score"] == 4.0

        # -------------------------------------------------------------
        # STEP 8: Proctoring Privacy & Examiner Inspection
        # -------------------------------------------------------------
        # Student cannot inspect proctoring summary -> HTTP 403
        student_proc_attempt = client.get(
            f"/exams/{exam_id}/sessions/{session_id}/proctor/summary",
            headers=headers_student,
        )
        assert student_proc_attempt.status_code == 403

        # Examiner inspects proctoring summary -> 200 OK
        ex_proc_res = client.get(
            f"/exams/{exam_id}/sessions/{session_id}/proctor/summary",
            headers=headers_examiner,
        )
        assert ex_proc_res.status_code == 200
        proc_summary = ex_proc_res.json()
        assert proc_summary["suspicion_score"] >= 20
        assert proc_summary["total_events"] >= 2

        # -------------------------------------------------------------
        # STEP 9: Subjective AI Grading, Examiner Review & Publish
        # -------------------------------------------------------------
        # Trigger AI evaluation on subjective responses
        ai_eval_res = client.post(
            f"/grading/sessions/{session_id}/evaluate-subjective",
            headers=headers_examiner,
        )
        assert ai_eval_res.status_code == 200

        # Examiner views grading queue
        queue_res = client.get(f"/grading/queue?exam_id={exam_id}", headers=headers_examiner)
        assert queue_res.status_code == 200
        queue_items = queue_res.json()
        assert len(queue_items) == 2  # Q3 and Q4

        # Examiner grades Q3 (Short Answer): awards 4.5
        grade_q3 = client.post(
            f"/grading/sessions/{session_id}/questions/{q3['id']}/grade",
            json={"marks_awarded": 4.5, "feedback": "Accurate explanation of leader quorum replication.", "finalize": True},
            headers=headers_examiner,
        )
        assert grade_q3.status_code == 200
        assert grade_q3.json()["marks_awarded"] == 4.5

        # Examiner grades Q4 (Image Answer): awards 4.0
        grade_q4 = client.post(
            f"/grading/sessions/{session_id}/questions/{q4['id']}/grade",
            json={"marks_awarded": 4.0, "feedback": "RPC client-server stub execution well illustrated.", "finalize": True},
            headers=headers_examiner,
        )
        assert grade_q4.status_code == 200
        assert grade_q4.json()["marks_awarded"] == 4.0

        # Total score: 2.0 (Q1) + 2.0 (Q2) + 4.5 (Q3) + 4.0 (Q4) = 12.5 marks
        sess_db = db_session.scalar(select(ExamSession).where(ExamSession.id == session_id))
        assert sess_db.total_score == 12.5

        # Pre-publication: candidate sees evaluation in progress
        res_pre_pub = client.get(
            f"/exams/{exam_id}/sessions/{session_id}/student-results",
            headers=headers_student,
        )
        assert res_pre_pub.status_code == 200
        assert res_pre_pub.json()["results_published"] is False

        # Examiner publishes results
        pub_res = client.post(f"/exams/{exam_id}/publish-results", headers=headers_examiner)
        assert pub_res.status_code == 200
        assert pub_res.json()["results_published"] is True

        # -------------------------------------------------------------
        # STEP 10: Candidate Scorecard & Performance Review
        # -------------------------------------------------------------
        res_post_pub = client.get(
            f"/exams/{exam_id}/sessions/{session_id}/student-results",
            headers=headers_student,
        )
        assert res_post_pub.status_code == 200
        report = res_post_pub.json()
        assert report["results_published"] is True
        assert report["total_score"] == 12.5
        assert report["total_marks_possible"] == 15.0
        assert report["percentage"] == 83.3
        assert len(report["questions"]) == 4

        # Verify strict privacy: zero proctoring data in candidate view
        assert "suspicion_score" not in report
        assert "proctor_events" not in report
        assert "telemetry" not in report

from datetime import datetime, timezone, timedelta
import pytest
from fastapi.testclient import TestClient


class TestExaminationConfiguration:
    """Tests for Examination creation, validation, and question selection configuration."""

    def test_exam_creation_and_retrieval(self, client: TestClient, examiner_token: str, student_token: str):
        """Verify examiner can create and retrieve examinations, while students see published ones."""
        examiner_headers = {"Authorization": f"Bearer {examiner_token}"}
        student_headers = {"Authorization": f"Bearer {student_token}"}

        now = datetime.now(timezone.utc)
        payload = {
            "title": "Data Structures Final Exam",
            "subject": "Computer Science",
            "duration": 90,
            "total_questions": 0,
            "start_time": (now + timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=4)).isoformat(),
            "randomize_questions": True,
            "enable_negative_marking": True,
            "proctoring_settings": {
                "gaze_sensitivity": 0.8,
                "tab_switch_warning_threshold": 2,
                "webcam_required": True,
            },
            "is_published": True,
        }

        # Create Exam
        create_res = client.post("/exams", json=payload, headers=examiner_headers)
        assert create_res.status_code == 201
        exam_data = create_res.json()
        assert exam_data["id"] is not None
        assert exam_data["title"] == payload["title"]
        assert exam_data["duration"] == 90
        assert exam_data["proctoring_settings"]["gaze_sensitivity"] == 0.8
        assert exam_data["proctoring_settings"]["tab_switch_warning_threshold"] == 2
        assert exam_data["randomize_questions"] is True
        assert exam_data["enable_negative_marking"] is True

        exam_id = exam_data["id"]

        # Retrieve Exam by ID
        get_res = client.get(f"/exams/{exam_id}", headers=examiner_headers)
        assert get_res.status_code == 200
        assert get_res.json()["title"] == payload["title"]

        # Student lists exams -> should see this published exam
        student_list = client.get("/exams", headers=student_headers)
        assert student_list.status_code == 200
        assert any(e["id"] == exam_id for e in student_list.json())

    def test_invalid_examination_duration_and_time_windows(self, client: TestClient, examiner_token: str):
        """Verify validation of duration <= 0, inverted start/end times, and window shorter than duration."""
        headers = {"Authorization": f"Bearer {examiner_token}"}
        now = datetime.now(timezone.utc)

        # 1. Duration <= 0 -> 422
        invalid_duration = {
            "title": "Invalid Duration Exam",
            "subject": "Science",
            "duration": 0,
            "start_time": (now + timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=3)).isoformat(),
        }
        res_dur = client.post("/exams", json=invalid_duration, headers=headers)
        assert res_dur.status_code == 422

        # 2. Inverted start and end times (start_time >= end_time) -> 422
        inverted_times = {
            "title": "Inverted Times Exam",
            "subject": "Science",
            "duration": 60,
            "start_time": (now + timedelta(hours=4)).isoformat(),
            "end_time": (now + timedelta(hours=2)).isoformat(),
        }
        res_inv = client.post("/exams", json=inverted_times, headers=headers)
        assert res_inv.status_code == 422
        assert "earlier than end_time" in res_inv.text

        # 3. Exam window is shorter than exam duration -> 422
        short_window = {
            "title": "Window Too Short Exam",
            "subject": "Science",
            "duration": 120,  # 120 minutes required
            "start_time": (now + timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=2)).isoformat(),  # Only 60 min window
        }
        res_short = client.post("/exams", json=short_window, headers=headers)
        assert res_short.status_code == 422
        assert "shorter than exam duration" in res_short.text

    def test_invalid_difficulty_distributions(self, client: TestClient, examiner_token: str):
        """Verify validation of difficulty distributions: sum mismatch, negative count, invalid key."""
        headers = {"Authorization": f"Bearer {examiner_token}"}
        now = datetime.now(timezone.utc)

        # 1. Distribution sum (10) != total_questions (15) -> 422
        mismatched_sum = {
            "title": "Mismatched Sum Exam",
            "subject": "Biology",
            "duration": 60,
            "total_questions": 15,
            "start_time": (now + timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=3)).isoformat(),
            "question_distribution": {
                "difficulty": {"easy": 3, "medium": 5, "hard": 2}  # sum is 10 != 15
            },
        }
        res_sum = client.post("/exams", json=mismatched_sum, headers=headers)
        assert res_sum.status_code == 422
        assert "does not match total_questions" in res_sum.text

        # 2. Negative count in distribution -> 422
        negative_count = {
            "title": "Negative Count Exam",
            "subject": "Biology",
            "duration": 60,
            "total_questions": 5,
            "start_time": (now + timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=3)).isoformat(),
            "question_distribution": {
                "difficulty": {"easy": -2, "medium": 4, "hard": 3}
            },
        }
        res_neg = client.post("/exams", json=negative_count, headers=headers)
        assert res_neg.status_code == 422
        assert "non-negative" in res_neg.text

        # 3. Invalid difficulty name -> 422
        invalid_diff = {
            "title": "Invalid Diff Key Exam",
            "subject": "Biology",
            "duration": 60,
            "total_questions": 5,
            "start_time": (now + timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=3)).isoformat(),
            "question_distribution": {
                "difficulty": {"impossible": 5}
            },
        }
        res_diff = client.post("/exams", json=invalid_diff, headers=headers)
        assert res_diff.status_code == 422
        assert "Invalid difficulty" in res_diff.text

    def test_insufficient_question_availability(self, client: TestClient, examiner_token: str):
        """Verify that attempting to configure an exam exceeding question bank availability returns 400."""
        headers = {"Authorization": f"Bearer {examiner_token}"}
        now = datetime.now(timezone.utc)

        # 1. Create only 2 easy questions for subject 'Quantum Physics'
        for i in range(2):
            q_payload = {
                "subject": "Quantum Physics",
                "question_text": f"Question {i+1} on Quantum Physics",
                "question_type": "short_answer",
                "difficulty": "easy",
                "marks": 2.0,
            }
            res_q = client.post("/questions", json=q_payload, headers=headers)
            assert res_q.status_code == 201

        # 2. Attempt to create exam requiring 10 easy questions in 'Quantum Physics' -> 400
        insufficient_diff = {
            "title": "Quantum Physics Midterm",
            "subject": "Quantum Physics",
            "duration": 60,
            "total_questions": 10,
            "start_time": (now + timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=3)).isoformat(),
            "question_distribution": {
                "difficulty": {"easy": 10}
            },
        }
        res_fail = client.post("/exams", json=insufficient_diff, headers=headers)
        assert res_fail.status_code == 400
        assert "Insufficient questions available for difficulty 'easy'" in res_fail.json()["detail"]

        # 3. Create exam without questions, then configure via POST /exams/{id}/questions with insufficient pool
        valid_exam_payload = {
            "title": "Quantum Physics Empty Exam",
            "subject": "Quantum Physics",
            "duration": 60,
            "total_questions": 0,
            "start_time": (now + timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=3)).isoformat(),
        }
        res_exam = client.post("/exams", json=valid_exam_payload, headers=headers)
        assert res_exam.status_code == 201
        exam_id = res_exam.json()["id"]

        config_payload = {
            "difficulty_distribution": {"easy": 1, "hard": 5},  # 5 hard requested, 0 exist
            "total_questions": 6,
        }
        res_config_fail = client.post(f"/exams/{exam_id}/questions", json=config_payload, headers=headers)
        assert res_config_fail.status_code == 400
        assert "Insufficient questions available for difficulty 'hard'" in res_config_fail.json()["detail"]

    def test_student_cannot_modify_exam_configuration(
        self, client: TestClient, examiner_token: str, student_token: str
    ):
        """Verify that students cannot modify or configure examinations."""
        examiner_headers = {"Authorization": f"Bearer {examiner_token}"}
        student_headers = {"Authorization": f"Bearer {student_token}"}
        now = datetime.now(timezone.utc)

        # Examiner creates exam
        create_res = client.post(
            "/exams",
            json={
                "title": "Chemistry Quiz",
                "subject": "Chemistry",
                "duration": 45,
                "start_time": (now + timedelta(hours=1)).isoformat(),
                "end_time": (now + timedelta(hours=2)).isoformat(),
            },
            headers=examiner_headers,
        )
        assert create_res.status_code == 201
        exam_id = create_res.json()["id"]

        # Student attempts PUT /exams/{id} -> 403
        update_res = client.put(
            f"/exams/{exam_id}",
            json={"title": "Hacked Exam Title", "duration": 10},
            headers=student_headers,
        )
        assert update_res.status_code == 403

        # Student attempts POST /exams/{id}/questions -> 403
        config_res = client.post(
            f"/exams/{exam_id}/questions",
            json={"difficulty_distribution": {"easy": 1}},
            headers=student_headers,
        )
        assert config_res.status_code == 403


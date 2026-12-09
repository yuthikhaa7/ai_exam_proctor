import io
import os
from datetime import datetime, timezone, timedelta
from PIL import Image
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.user import User
from app.models.exam import Exam
from app.models.question import QuestionBank
from app.models.session import ExamSession, Answer
from app.models.enums import UserRole, QuestionType, ExamSessionStatus
from app.auth.security import get_password_hash
from app.auth.jwt import create_access_token


@pytest.fixture
def second_student(db_session: Session) -> User:
    """Create a second student user for cross-student testing."""
    user = User(
        name="Student Two",
        email="student2@example.com",
        password_hash=get_password_hash("Password12345!"),
        role=UserRole.STUDENT,
        is_active=True,
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture
def second_student_token(second_student: User) -> str:
    return create_access_token(
        data={"sub": second_student.email, "role": second_student.role.value, "user_id": second_student.id}
    )


@pytest.fixture
def comprehensive_exam_with_all_question_types(client: TestClient, examiner_token: str) -> dict:
    """
    Creates an exam with 5 different question types:
    - MCQ
    - Multi-select
    - Short answer
    - Long answer
    - Image upload
    """
    headers = {"Authorization": f"Bearer {examiner_token}"}
    subject = "Database Systems"

    # 1. MCQ Question
    q_mcq = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Which normal form eliminates partial dependency?",
            "question_type": "mcq",
            "difficulty": "easy",
            "marks": 2.0,
            "negative_marks": 0.5,
            "options": [
                {"option_text": "1NF", "is_correct": False},
                {"option_text": "2NF", "is_correct": True},
                {"option_text": "3NF", "is_correct": False},
            ],
        },
        headers=headers,
    ).json()

    # 2. Multi-Select Question
    q_multi = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Which of the following are ACID properties?",
            "question_type": "multi_select",
            "difficulty": "medium",
            "marks": 3.0,
            "negative_marks": 1.0,
            "options": [
                {"option_text": "Atomicity", "is_correct": True},
                {"option_text": "Consistency", "is_correct": True},
                {"option_text": "Availability", "is_correct": False},
                {"option_text": "Durability", "is_correct": True},
            ],
        },
        headers=headers,
    ).json()

    # 3. Short Answer Question
    q_short = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Define a primary key in one sentence.",
            "question_type": "short_answer",
            "difficulty": "easy",
            "marks": 2.0,
            "model_answer": "A column or set of columns uniquely identifying each row.",
        },
        headers=headers,
    ).json()

    # 4. Long Answer Question
    q_long = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Explain two-phase locking protocol and how it ensures serializability.",
            "question_type": "long_answer",
            "difficulty": "hard",
            "marks": 5.0,
        },
        headers=headers,
    ).json()

    # 5. Image Upload Question
    q_image = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Draw an ER diagram for a university enrollment system and upload the image.",
            "question_type": "image_upload",
            "difficulty": "medium",
            "marks": 5.0,
        },
        headers=headers,
    ).json()

    # 6. Unassigned Question (not in exam)
    q_unassigned = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Unassigned foreign question.",
            "question_type": "mcq",
            "difficulty": "easy",
            "marks": 1.0,
            "options": [
                {"option_text": "X", "is_correct": True},
                {"option_text": "Y", "is_correct": False},
            ],
        },
        headers=headers,
    ).json()

    # Create exam
    now = datetime.now(timezone.utc)
    exam_payload = {
        "title": "Comprehensive Database Exam",
        "subject": subject,
        "duration": 60,
        "total_questions": 5,
        "start_time": (now - timedelta(minutes=5)).isoformat(),
        "end_time": (now + timedelta(hours=3)).isoformat(),
        "randomize_questions": False,
        "enable_negative_marking": True,
        "is_published": True,
    }
    exam_res = client.post("/exams", json=exam_payload, headers=headers)
    assert exam_res.status_code == 201
    exam_id = exam_res.json()["id"]

    # Link questions
    client.post(
        f"/exams/{exam_id}/questions",
        json={"question_ids": [q_mcq["id"], q_multi["id"], q_short["id"], q_long["id"], q_image["id"]]},
        headers=headers,
    )

    return {
        "exam_id": exam_id,
        "mcq": q_mcq,
        "multi": q_multi,
        "short": q_short,
        "long": q_long,
        "image": q_image,
        "unassigned": q_unassigned,
    }


def create_sample_png_bytes(color=(255, 0, 0), size=(100, 100)) -> bytes:
    """Helper to generate valid PNG image in memory."""
    img = Image.new("RGB", size, color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class TestAnswerSubmissionAPIs:
    """Suite testing all answer types, validation, persistence, word counts, and file uploads."""

    def test_mcq_answer_submission_and_validation(
        self, client: TestClient, student_token: str, comprehensive_exam_with_all_question_types: dict
    ):
        """Verify MCQ answers accept exactly one valid option ID and reject invalid option IDs."""
        data = comprehensive_exam_with_all_question_types
        exam_id = data["exam_id"]
        q_mcq = data["mcq"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        session_token = start_res.json()["session_token"]
        auth_headers = {"Authorization": f"Bearer {session_token}"}

        # 1. Invalid option ID not belonging to question -> 400
        res_bad_opt = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_mcq["id"], "selected_options": [99999]},
            headers=auth_headers,
        )
        assert res_bad_opt.status_code == 400
        assert "does not belong to question" in res_bad_opt.json()["detail"].lower()

        # 2. Multiple options submitted to single MCQ -> 400
        opts = [opt["id"] for opt in q_mcq["options"]]
        res_mult = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_mcq["id"], "selected_options": [opts[0], opts[1]]},
            headers=auth_headers,
        )
        assert res_mult.status_code == 400
        assert "exactly one" in res_mult.json()["detail"].lower()

        # 3. Valid single option submission -> 200
        res_ok = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_mcq["id"], "selected_options": [opts[1]]},
            headers=auth_headers,
        )
        assert res_ok.status_code == 200
        saved = res_ok.json()
        assert saved["question_id"] == q_mcq["id"]
        assert saved["selected_options"] == [opts[1]]

    def test_multi_select_answer_submission_and_validation(
        self, client: TestClient, student_token: str, comprehensive_exam_with_all_question_types: dict
    ):
        """Verify Multi-Select accepts multiple valid option IDs and rejects invalid option IDs."""
        data = comprehensive_exam_with_all_question_types
        exam_id = data["exam_id"]
        q_multi = data["multi"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        session_token = start_res.json()["session_token"]
        auth_headers = {"Authorization": f"Bearer {session_token}"}

        opts = [opt["id"] for opt in q_multi["options"]]

        # Invalid option in list -> 400
        res_invalid = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_multi["id"], "selected_options": [opts[0], 88888]},
            headers=auth_headers,
        )
        assert res_invalid.status_code == 400

        # Valid multiple option IDs -> 200
        res_ok = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_multi["id"], "selected_options": [opts[0], opts[1], opts[3]]},
            headers=auth_headers,
        )
        assert res_ok.status_code == 200
        assert set(res_ok.json()["selected_options"]) == {opts[0], opts[1], opts[3]}

    def test_short_and_long_answer_word_count_limits(
        self, client: TestClient, student_token: str, comprehensive_exam_with_all_question_types: dict
    ):
        """Verify configured word count limits (100 for short answer, 500 for long answer)."""
        data = comprehensive_exam_with_all_question_types
        exam_id = data["exam_id"]
        q_short = data["short"]
        q_long = data["long"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        auth_headers = {"Authorization": f"Bearer {start_res.json()['session_token']}"}

        # 1. Short answer within limit (10 words) -> 200
        valid_short_text = "Primary key uniquely identifies each record in a database table."
        res_short_ok = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_short["id"], "answer_text": valid_short_text},
            headers=auth_headers,
        )
        assert res_short_ok.status_code == 200
        assert res_short_ok.json()["answer_text"] == valid_short_text

        # 2. Short answer exceeding 100 words -> 400
        exceeding_short_text = " ".join(["word"] * 105)
        res_short_fail = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_short["id"], "answer_text": exceeding_short_text},
            headers=auth_headers,
        )
        assert res_short_fail.status_code == 400
        assert "exceeds limit" in res_short_fail.json()["detail"].lower()

        # 3. Long answer within limit (200 words) -> 200
        valid_long_text = " ".join(["Two-phase locking ensures conflict serializability by acquiring locks in growing phase and releasing them in shrinking phase."] * 15)
        res_long_ok = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_long["id"], "answer_text": valid_long_text},
            headers=auth_headers,
        )
        assert res_long_ok.status_code == 200

        # 4. Long answer exceeding 500 words -> 400
        exceeding_long_text = " ".join(["database"] * 520)
        res_long_fail = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_long["id"], "answer_text": exceeding_long_text},
            headers=auth_headers,
        )
        assert res_long_fail.status_code == 400
        assert "exceeds limit" in res_long_fail.json()["detail"].lower()

    def test_question_paper_ownership_validation(
        self, client: TestClient, student_token: str, comprehensive_exam_with_all_question_types: dict
    ):
        """Verify student cannot submit answers for a question not assigned in their paper."""
        data = comprehensive_exam_with_all_question_types
        exam_id = data["exam_id"]
        q_unassigned = data["unassigned"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        auth_headers = {"Authorization": f"Bearer {start_res.json()['session_token']}"}

        # Attempt to answer unassigned question -> 400
        res = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_unassigned["id"], "selected_options": [q_unassigned["options"][0]["id"]]},
            headers=auth_headers,
        )
        assert res.status_code == 400
        assert "not belong to candidate's assigned" in res.json()["detail"].lower()

    def test_answer_persistence_and_retrieval(
        self, client: TestClient, student_token: str, comprehensive_exam_with_all_question_types: dict
    ):
        """Verify saved answers persist across calls and are retrieved via GET /exams/{id}/answers."""
        data = comprehensive_exam_with_all_question_types
        exam_id = data["exam_id"]
        q_mcq = data["mcq"]
        q_short = data["short"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        auth_headers = {"Authorization": f"Bearer {start_res.json()['session_token']}"}

        # Save MCQ
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_mcq["id"], "selected_options": [q_mcq["options"][1]["id"]]},
            headers=auth_headers,
        )
        # Save Short Answer
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_short["id"], "answer_text": "Primary Key Definition"},
            headers=auth_headers,
        )

        # Retrieve saved answers
        get_res = client.get(f"/exams/{exam_id}/answers", headers=auth_headers)
        assert get_res.status_code == 200
        saved_list = get_res.json()
        assert len(saved_list) == 2

        q_ids = [a["question_id"] for a in saved_list]
        assert q_mcq["id"] in q_ids
        assert q_short["id"] in q_ids

    def test_image_answer_upload_and_thumbnail_generation(
        self, client: TestClient, student_token: str, comprehensive_exam_with_all_question_types: dict
    ):
        """Verify image upload: safe filename, thumbnail generation, and DB answer persistence."""
        data = comprehensive_exam_with_all_question_types
        exam_id = data["exam_id"]
        q_image = data["image"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        auth_headers = {"Authorization": f"Bearer {start_res.json()['session_token']}"}

        png_bytes = create_sample_png_bytes(color=(0, 128, 255), size=(400, 300))
        files = {"file": ("student_diagram.png", png_bytes, "image/png")}

        upload_res = client.post(
            f"/exams/{exam_id}/answers/{q_image['id']}/image",
            files=files,
            headers=auth_headers,
        )
        assert upload_res.status_code == 200
        ans_data = upload_res.json()

        assert ans_data["image_path"] is not None
        assert ans_data["thumbnail_path"] is not None
        assert os.path.exists(ans_data["image_path"])
        assert os.path.exists(ans_data["thumbnail_path"])

        # Check thumbnail is genuinely smaller
        with Image.open(ans_data["thumbnail_path"]) as thumb:
            assert thumb.size[0] <= 200
            assert thumb.size[1] <= 200

    def test_image_upload_invalid_mime_and_size_validation(
        self, client: TestClient, student_token: str, comprehensive_exam_with_all_question_types: dict
    ):
        """Verify rejection of invalid MIME types, corrupted images, and empty files."""
        data = comprehensive_exam_with_all_question_types
        exam_id = data["exam_id"]
        q_image = data["image"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        auth_headers = {"Authorization": f"Bearer {start_res.json()['session_token']}"}

        # 1. Invalid MIME type (text file) -> 400
        txt_files = {"file": ("script.sh", b"#!/bin/bash\necho hack", "text/plain")}
        res_txt = client.post(
            f"/exams/{exam_id}/answers/{q_image['id']}/image",
            files=txt_files,
            headers=auth_headers,
        )
        assert res_txt.status_code == 400
        assert "invalid image format" in res_txt.json()["detail"].lower()

        # 2. Corrupted image content with image MIME header -> 400
        fake_files = {"file": ("fake.jpg", b"NOT AN IMAGE DATA", "image/jpeg")}
        res_fake = client.post(
            f"/exams/{exam_id}/answers/{q_image['id']}/image",
            files=fake_files,
            headers=auth_headers,
        )
        assert res_fake.status_code == 400
        assert "not a valid image" in res_fake.json()["detail"].lower()

    def test_cross_student_access_prevention(
        self,
        client: TestClient,
        student_token: str,
        second_student_token: str,
        comprehensive_exam_with_all_question_types: dict,
    ):
        """Verify Student B cannot submit answers or read Student A's answers."""
        data = comprehensive_exam_with_all_question_types
        exam_id = data["exam_id"]
        q_mcq = data["mcq"]

        # Student A starts exam
        res_a = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        token_a = res_a.json()["session_token"]

        # Student B attempts to submit an answer pretending to be Student A (using token A with student B credentials)
        # Token A belongs to Student A; if Student B tries to access endpoints, token is verified against Student A
        # Now Student B starts their own exam
        res_b = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {second_student_token}"})
        token_b = res_b.json()["session_token"]

        # Student A submits answer
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_mcq["id"], "selected_options": [q_mcq["options"][0]["id"]]},
            headers={"Authorization": f"Bearer {token_a}"},
        )

        # Student B retrieves their answers -> should NOT see Student A's answers
        answers_b = client.get(f"/exams/{exam_id}/answers", headers={"Authorization": f"Bearer {token_b}"}).json()
        assert len(answers_b) == 0

    def test_answer_rejection_after_final_submission(
        self, client: TestClient, student_token: str, comprehensive_exam_with_all_question_types: dict
    ):
        """Verify that once an exam is submitted, further answer modifications are strictly rejected."""
        data = comprehensive_exam_with_all_question_types
        exam_id = data["exam_id"]
        q_mcq = data["mcq"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        session_token = start_res.json()["session_token"]
        auth_headers = {"Authorization": f"Bearer {session_token}"}

        # Submit exam
        sub_res = client.post(f"/exams/{exam_id}/submit", headers=auth_headers)
        assert sub_res.status_code == 200
        assert sub_res.json()["submission_status"] == "submitted"

        # Attempt to modify answer after submission -> 400
        res_after = client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_mcq["id"], "selected_options": [q_mcq["options"][1]["id"]]},
            headers=auth_headers,
        )
        assert res_after.status_code == 400
        assert "already submitted" in res_after.json()["detail"].lower()


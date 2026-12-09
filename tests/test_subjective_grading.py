import io
from datetime import datetime, timezone, timedelta
from PIL import Image
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.user import User
from app.models.enums import UserRole
from app.models.session import ExamSession, Result
from app.services.ocr_service import extract_text_from_image
from app.services.llm_grading_service import evaluate_subjective_answer


def create_test_image_bytes(color=(255, 255, 255), size=(150, 50)) -> bytes:
    img = Image.new("RGB", size, color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture
def exam_with_subjective_and_image(client: TestClient, examiner_token: str) -> dict:
    headers = {"Authorization": f"Bearer {examiner_token}"}
    subject = "Artificial Intelligence"

    # 1. Short answer
    q_short = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Define supervised learning and give an example application.",
            "question_type": "short_answer",
            "difficulty": "medium",
            "marks": 5.0,
            "model_answer": "Supervised learning algorithms learn a mapping from labeled input data to output labels, such as spam email classification.",
        },
        headers=headers,
    ).json()

    # 2. Image upload
    q_image = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Draw a diagram of a single-layer perceptron with weights and bias.",
            "question_type": "image_upload",
            "difficulty": "hard",
            "marks": 5.0,
            "model_answer": "Inputs multiplied by weights, summed with bias, passed through activation function.",
        },
        headers=headers,
    ).json()

    now = datetime.now(timezone.utc)
    exam = client.post(
        "/exams",
        json={
            "title": "AI & Neural Networks Midterm",
            "subject": subject,
            "duration": 60,
            "total_questions": 2,
            "start_time": (now - timedelta(minutes=5)).isoformat(),
            "end_time": (now + timedelta(hours=3)).isoformat(),
            "is_published": True,
        },
        headers=headers,
    ).json()

    client.post(
        f"/exams/{exam['id']}/questions",
        json={"question_ids": [q_short["id"], q_image["id"]]},
        headers=headers,
    )

    return {"exam": exam, "q_short": q_short, "q_image": q_image}


class TestSubjectiveGradingAndExaminerReview:
    def test_llm_grading_heuristic_and_structure(self):
        """Verify LLM evaluation outputs expected schema with suggestions, feedback, and key points."""
        eval_result = evaluate_subjective_answer(
            question_text="What is gradient descent?",
            model_answer="An optimization algorithm to minimize cost function by iteratively moving in opposite direction of gradient.",
            student_answer="Gradient descent is an optimization algorithm that iteratively minimizes a cost function using gradient steps.",
            max_marks=5.0,
        )
        assert "suggested_marks" in eval_result
        assert "justification" in eval_result
        assert "key_points_matched" in eval_result
        assert "key_points_missed" in eval_result
        assert "feedback" in eval_result
        assert 0.0 <= eval_result["suggested_marks"] <= 5.0
        assert len(eval_result["key_points_matched"]) > 0

    def test_ocr_service_graceful_handling(self, tmp_path):
        """Verify OCR handles valid images gracefully even without native tesseract installation."""
        img_path = str(tmp_path / "test_answer.png")
        Image.new("RGB", (100, 100), color=(255, 255, 255)).save(img_path)

        res = extract_text_from_image(img_path)
        assert "text" in res
        assert "method" in res

    def test_complete_subjective_workflow_and_examiner_override(
        self,
        client: TestClient,
        student_token: str,
        examiner_token: str,
        exam_with_subjective_and_image: dict,
        db_session: Session,
    ):
        """
        Verify end-to-end subjective submission, AI evaluation trigger,
        examiner grading queue inspection, manual mark override, publication, and student result view.
        """
        data = exam_with_subjective_and_image
        exam_id = data["exam"]["id"]
        q_short = data["q_short"]
        q_image = data["q_image"]

        # 1. Student starts exam
        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        assert start_res.status_code in (200, 201)
        sess_token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        auth_st = {"Authorization": f"Bearer {sess_token}"}
        auth_ex = {"Authorization": f"Bearer {examiner_token}"}

        # 2. Student submits short answer
        client.post(
            f"/exams/{exam_id}/answers",
            json={
                "question_id": q_short["id"],
                "answer_text": "Supervised learning trains a model on input features mapped to labels, e.g. predicting spam vs non-spam emails.",
            },
            headers=auth_st,
        )

        # 3. Student uploads image answer
        img_bytes = create_test_image_bytes()
        client.post(
            f"/exams/{exam_id}/answers/{q_image['id']}/image",
            files={"file": ("diagram.png", img_bytes, "image/png")},
            headers=auth_st,
        )

        # 4. Final submission
        sub_res = client.post(f"/exams/{exam_id}/submit", headers=auth_st)
        assert sub_res.status_code == 200

        # 5. Examiner triggers AI subjective grading for session
        eval_res = client.post(f"/grading/sessions/{session_id}/evaluate-subjective", headers=auth_ex)
        assert eval_res.status_code == 200
        assert eval_res.json()["evaluated_questions_count"] >= 1

        # 6. Examiner checks grading queue
        queue_res = client.get(f"/grading/queue?exam_id={exam_id}", headers=auth_ex)
        assert queue_res.status_code == 200
        items = queue_res.json()
        assert len(items) == 2  # q_short and q_image
        short_item = next(i for i in items if i["question_id"] == q_short["id"])
        assert short_item["ai_suggested_marks"] is not None
        assert short_item["is_finalized"] is False

        # 7. Examiner overrides / finalizes marks for short answer
        grade_res = client.post(
            f"/grading/sessions/{session_id}/questions/{q_short['id']}/grade",
            json={"marks_awarded": 4.5, "feedback": "Well explained, clear spam classifier example.", "finalize": True},
            headers=auth_ex,
        )
        assert grade_res.status_code == 200
        assert grade_res.json()["marks_awarded"] == 4.5
        assert grade_res.json()["is_finalized"] is True

        # Examiner grades image answer
        grade_img = client.post(
            f"/grading/sessions/{session_id}/questions/{q_image['id']}/grade",
            json={"marks_awarded": 4.0, "feedback": "Diagram clearly depicts perceptron weights and bias.", "finalize": True},
            headers=auth_ex,
        )
        assert grade_img.status_code == 200

        # Check total score on session updated to 8.5
        sess = db_session.scalar(select(ExamSession).where(ExamSession.id == session_id))
        assert sess.total_score == 8.5

        # 8. Student result before publication shows evaluation in progress
        res_pre_pub = client.get(
            f"/exams/{exam_id}/sessions/{session_id}/student-results",
            headers={"Authorization": f"Bearer {student_token}"},
        )
        assert res_pre_pub.status_code == 200
        assert res_pre_pub.json()["status"] == "evaluation_in_progress"

        # 9. Examiner publishes results
        pub_res = client.post(f"/exams/{exam_id}/publish-results", headers=auth_ex)
        assert pub_res.status_code == 200
        assert pub_res.json()["results_published"] is True

        # 10. Student result after publication displays full score report
        res_post_pub = client.get(
            f"/exams/{exam_id}/sessions/{session_id}/student-results",
            headers={"Authorization": f"Bearer {student_token}"},
        )
        assert res_post_pub.status_code == 200
        report = res_post_pub.json()
        assert report["results_published"] is True
        assert report["total_score"] == 8.5
        assert report["total_marks_possible"] == 10.0
        assert report["percentage"] == 85.0
        assert len(report["questions"]) == 2
        # Verify proctoring logs or suspicion score are NEVER exposed to student
        assert "suspicion_score" not in report
        assert "proctor_events" not in report

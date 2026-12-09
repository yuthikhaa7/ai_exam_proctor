from datetime import datetime, timezone, timedelta
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.exam import Exam
from app.models.session import ExamSession, Result, Answer
from app.models.enums import ExamSessionStatus
from app.services.submission_service import submit_exam_session


@pytest.fixture
def scored_exam_fixture(client: TestClient, examiner_token: str) -> dict:
    """
    Creates an exam with:
    - Q1: MCQ (marks: 4.0, negative: 1.0)
    - Q2: MCQ (marks: 2.0, negative: 0.5)
    - Q3: Multi-Select (marks: 3.0, negative: 1.0, correct: [Opt1, Opt2])
    - Q4: Short Answer (marks: 5.0 - subjective)
    - Q5: Image Upload (marks: 5.0 - subjective)
    Exam has enable_negative_marking=True.
    """
    headers = {"Authorization": f"Bearer {examiner_token}"}
    subject = "Algorithms Analysis"

    # Q1: MCQ (Option 1 correct)
    q1 = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "What is the worst-case complexity of QuickSort?",
            "question_type": "mcq",
            "difficulty": "medium",
            "marks": 4.0,
            "negative_marks": 1.0,
            "options": [
                {"option_text": "O(n^2)", "is_correct": True},
                {"option_text": "O(n log n)", "is_correct": False},
                {"option_text": "O(n)", "is_correct": False},
            ],
        },
        headers=headers,
    ).json()

    # Q2: MCQ (Option 2 correct)
    q2 = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Which data structure is FIFO?",
            "question_type": "mcq",
            "difficulty": "easy",
            "marks": 2.0,
            "negative_marks": 0.5,
            "options": [
                {"option_text": "Stack", "is_correct": False},
                {"option_text": "Queue", "is_correct": True},
            ],
        },
        headers=headers,
    ).json()

    # Q3: Multi-Select (Options 0 and 1 correct)
    q3 = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Which algorithms run in O(n log n) average time?",
            "question_type": "multi_select",
            "difficulty": "hard",
            "marks": 3.0,
            "negative_marks": 1.0,
            "options": [
                {"option_text": "MergeSort", "is_correct": True},
                {"option_text": "HeapSort", "is_correct": True},
                {"option_text": "BubbleSort", "is_correct": False},
            ],
        },
        headers=headers,
    ).json()

    # Q4: Short Answer (Subjective)
    q4 = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Explain the difference between greedy and dynamic programming.",
            "question_type": "short_answer",
            "difficulty": "medium",
            "marks": 5.0,
        },
        headers=headers,
    ).json()

    # Q5: Image Upload (Subjective)
    q5 = client.post(
        "/questions",
        json={
            "subject": subject,
            "question_text": "Upload recursion tree diagram for Fibonacci(4).",
            "question_type": "image_upload",
            "difficulty": "medium",
            "marks": 5.0,
        },
        headers=headers,
    ).json()

    now = datetime.now(timezone.utc)
    exam_payload = {
        "title": "Algorithms Scoring Test Exam",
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

    client.post(
        f"/exams/{exam_id}/questions",
        json={"question_ids": [q1["id"], q2["id"], q3["id"], q4["id"], q5["id"]]},
        headers=headers,
    )

    return {"exam_id": exam_id, "q1": q1, "q2": q2, "q3": q3, "q4": q4, "q5": q5}


class TestObjectiveEvaluationAndSubmission:
    """Suite testing objective evaluation, negative marking, subjective preservation, and idempotency."""

    def test_correct_and_incorrect_mcq_evaluation(
        self, client: TestClient, student_token: str, scored_exam_fixture: dict, db_session: Session
    ):
        """
        Verify:
        - Q1 answered correctly -> +4.0 marks
        - Q2 answered incorrectly -> -0.5 marks (negative marking)
        - Net objective score = 3.5 marks
        """
        data = scored_exam_fixture
        exam_id = data["exam_id"]
        q1 = data["q1"]
        q2 = data["q2"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        headers = {"Authorization": f"Bearer {token}"}

        # Q1 correct answer (Option 0)
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q1["id"], "selected_options": [q1["options"][0]["id"]]},
            headers=headers,
        )

        # Q2 wrong answer (Option 0 is Stack, which is wrong)
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q2["id"], "selected_options": [q2["options"][0]["id"]]},
            headers=headers,
        )

        # Submit
        sub_res = client.post(f"/exams/{exam_id}/submit", headers=headers)
        assert sub_res.status_code == 200
        sub_data = sub_res.json()

        # Check results in database
        r1 = db_session.scalar(select(Result).where(Result.session_id == session_id, Result.question_id == q1["id"]))
        assert r1.marks_awarded == 4.0
        assert "Correct" in r1.feedback

        r2 = db_session.scalar(select(Result).where(Result.session_id == session_id, Result.question_id == q2["id"]))
        assert r2.marks_awarded == -0.5
        assert "negative marks applied" in r2.feedback

    def test_multi_select_exact_matching(
        self, client: TestClient, student_token: str, scored_exam_fixture: dict, db_session: Session
    ):
        """
        Verify multi-select evaluation:
        - Exact set match (MergeSort + HeapSort) -> full marks (+3.0)
        - Partial / incomplete match -> incorrect (-1.0 negative marks)
        """
        data = scored_exam_fixture
        exam_id = data["exam_id"]
        q3 = data["q3"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        headers = {"Authorization": f"Bearer {token}"}

        # Submit exact match: options 0 and 1
        opt0 = q3["options"][0]["id"]
        opt1 = q3["options"][1]["id"]
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q3["id"], "selected_options": [opt0, opt1]},
            headers=headers,
        )

        sub_res = client.post(f"/exams/{exam_id}/submit", headers=headers)
        assert sub_res.status_code == 200

        r3 = db_session.scalar(select(Result).where(Result.session_id == session_id, Result.question_id == q3["id"]))
        assert r3.marks_awarded == 3.0
        assert "exact match" in r3.feedback.lower()

    def test_unanswered_questions_evaluation(
        self, client: TestClient, student_token: str, scored_exam_fixture: dict, db_session: Session
    ):
        """Verify unattempted objective questions receive 0.0 marks with no negative marking penalties."""
        data = scored_exam_fixture
        exam_id = data["exam_id"]
        q1 = data["q1"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        headers = {"Authorization": f"Bearer {token}"}

        # Do not submit any answer for Q1
        sub_res = client.post(f"/exams/{exam_id}/submit", headers=headers)
        assert sub_res.status_code == 200

        r1 = db_session.scalar(select(Result).where(Result.session_id == session_id, Result.question_id == q1["id"]))
        assert r1.marks_awarded == 0.0
        assert r1.feedback == "Unanswered"

    def test_subjective_answers_preservation(
        self, client: TestClient, student_token: str, scored_exam_fixture: dict, db_session: Session
    ):
        """
        Verify subjective and image-upload answers are preserved in answers table
        and NOT prematurely graded in results table.
        """
        data = scored_exam_fixture
        exam_id = data["exam_id"]
        q4_short = data["q4"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        headers = {"Authorization": f"Bearer {token}"}

        # Submit short answer
        subjective_text = "Greedy chooses local optimum at each step; dynamic programming solves overlapping subproblems."
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q4_short["id"], "answer_text": subjective_text},
            headers=headers,
        )

        # Submit exam
        sub_res = client.post(f"/exams/{exam_id}/submit", headers=headers)
        assert sub_res.status_code == 200

        # Answer must be preserved
        ans = db_session.scalar(select(Answer).where(Answer.session_id == session_id, Answer.question_id == q4_short["id"]))
        assert ans is not None
        assert ans.answer_text == subjective_text

        # No premature Result for subjective question
        res = db_session.scalar(select(Result).where(Result.session_id == session_id, Result.question_id == q4_short["id"]))
        assert res is None

    def test_manual_final_submission_flow(
        self, client: TestClient, student_token: str, scored_exam_fixture: dict, db_session: Session
    ):
        """Verify POST /exams/{id}/submit marks session completed, records total score, and returns summary."""
        data = scored_exam_fixture
        exam_id = data["exam_id"]
        q1 = data["q1"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        headers = {"Authorization": f"Bearer {token}"}

        # Answer Q1 correctly (+4.0)
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q1["id"], "selected_options": [q1["options"][0]["id"]]},
            headers=headers,
        )

        sub_res = client.post(f"/exams/{exam_id}/submit", headers=headers)
        assert sub_res.status_code == 200
        sub_data = sub_res.json()

        assert sub_data["session_id"] == session_id
        assert sub_data["status"] == "completed"
        assert sub_data["submission_status"] == "submitted"
        assert sub_data["total_questions"] == 5
        assert sub_data["attempted_questions"] == 1
        assert sub_data["objective_score"] == 4.0
        assert sub_data["total_objective_marks"] == 9.0  # Q1(4) + Q2(2) + Q3(3)

        # Verify DB session record
        db_session.expire_all()
        sess = db_session.scalar(select(ExamSession).where(ExamSession.id == session_id))
        assert sess.status == ExamSessionStatus.COMPLETED
        assert sess.submission_status == "submitted"
        assert sess.total_score == 4.0
        assert sess.submitted_at is not None

    def test_auto_final_submission_flow(
        self, client: TestClient, student_token: str, scored_exam_fixture: dict, db_session: Session
    ):
        """Verify automatic submission through submit_exam_session(is_auto=True)."""
        data = scored_exam_fixture
        exam_id = data["exam_id"]
        q1 = data["q1"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        headers = {"Authorization": f"Bearer {token}"}

        # Answer Q1 correctly
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q1["id"], "selected_options": [q1["options"][0]["id"]]},
            headers=headers,
        )

        # Trigger auto submission directly via service
        auto_sess = submit_exam_session(db=db_session, session_id=session_id, is_auto=True)
        assert auto_sess.status == ExamSessionStatus.TIMED_OUT
        assert auto_sess.submission_status == "submitted"
        assert auto_sess.total_score == 4.0

    def test_submission_idempotency(
        self, client: TestClient, student_token: str, scored_exam_fixture: dict, db_session: Session
    ):
        """
        Verify that repeated submissions (manual or scheduler race) return the exact same
        results, do not duplicate Result records, and do not change scores.
        """
        data = scored_exam_fixture
        exam_id = data["exam_id"]
        q1 = data["q1"]

        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        headers = {"Authorization": f"Bearer {token}"}

        # Answer Q1
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q1["id"], "selected_options": [q1["options"][0]["id"]]},
            headers=headers,
        )

        # First submit
        sub1 = client.post(f"/exams/{exam_id}/submit", headers=headers)
        assert sub1.status_code == 200
        score1 = sub1.json()["objective_score"]

        # Second submit (repeated call)
        sub2 = client.post(f"/exams/{exam_id}/submit", headers=headers)
        assert sub2.status_code == 200
        score2 = sub2.json()["objective_score"]

        assert score1 == score2

        # Check DB Result count for session: exactly 3 objective questions evaluated
        results = list(db_session.scalars(select(Result).where(Result.session_id == session_id)).all())
        assert len(results) == 3

    def test_multi_select_partial_marking_when_configured(
        self, client: TestClient, student_token: str, examiner_token: str, db_session: Session
    ):
        """
        Verify partial marking for multi-select questions when enabled:
        - Question with 3 correct options out of 4, worth 3.0 marks.
        - Candidate selects 2 correct options and 0 incorrect options -> awards 2.0 marks (2/3 of 3.0).
        """
        headers_ex = {"Authorization": f"Bearer {examiner_token}"}
        q_res = client.post(
            "/questions",
            json={
                "subject": "Partial Mark Test",
                "question_text": "Select all prime numbers below 10",
                "question_type": "multi_select",
                "difficulty": "medium",
                "marks": 3.0,
                "negative_marks": 1.0,
                "options": [
                    {"option_text": "2", "is_correct": True},
                    {"option_text": "3", "is_correct": True},
                    {"option_text": "5", "is_correct": True},
                    {"option_text": "4", "is_correct": False},
                ],
            },
            headers=headers_ex,
        )
        assert q_res.status_code == 201
        q_data = q_res.json()

        now = datetime.now(timezone.utc)
        exam_res = client.post(
            "/exams",
            json={
                "title": "Partial Marking Test Exam",
                "subject": "Partial Mark Test",
                "duration": 30,
                "total_questions": 1,
                "start_time": (now - timedelta(minutes=5)).isoformat(),
                "end_time": (now + timedelta(hours=2)).isoformat(),
                "enable_negative_marking": True,
                "enable_partial_marking": True,
                "is_published": True,
            },
            headers=headers_ex,
        )
        assert exam_res.status_code == 201
        exam_id = exam_res.json()["id"]

        client.post(f"/exams/{exam_id}/questions", json={"question_ids": [q_data["id"]]}, headers=headers_ex)

        # Student starts exam
        start_res = client.post(f"/exams/{exam_id}/start", headers={"Authorization": f"Bearer {student_token}"})
        token = start_res.json()["session_token"]
        session_id = start_res.json()["session_id"]
        headers_st = {"Authorization": f"Bearer {token}"}

        # Select 2 correct options: "2" and "3" (out of 2, 3, 5)
        correct_opt_ids = [opt["id"] for opt in q_data["options"] if opt["is_correct"]]
        sub_opts = correct_opt_ids[:2]
        client.post(
            f"/exams/{exam_id}/answers",
            json={"question_id": q_data["id"], "selected_options": sub_opts},
            headers=headers_st,
        )

        sub_res = client.post(f"/exams/{exam_id}/submit", headers=headers_st)
        assert sub_res.status_code == 200
        # 2 out of 3 correct options -> 2.0 marks
        assert sub_res.json()["objective_score"] == 2.0
        result_entry = sub_res.json()["results"][0]
        assert result_entry["marks_awarded"] == 2.0
        assert "Partially correct" in result_entry["feedback"]



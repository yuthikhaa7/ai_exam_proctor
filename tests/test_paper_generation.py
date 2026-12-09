from datetime import datetime, timezone, timedelta
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.models.user import User
from app.models.enums import UserRole
from app.models.session import ExamSession, SessionQuestion
from app.auth.security import get_password_hash
from app.auth.jwt import create_access_token


class TestRandomizedQuestionPaperGeneration:
    """Tests for deterministic question selection, persistence, and student authorization."""

    @pytest.fixture
    def second_student(self, db_session: Session) -> User:
        """Create a second student for multi-candidate testing."""
        user = User(
            name="Bob Student",
            email="bob.student@example.com",
            password_hash=get_password_hash("BobPassword123!"),
            role=UserRole.STUDENT,
            is_active=True,
        )
        db_session.add(user)
        db_session.commit()
        db_session.refresh(user)
        return user

    @pytest.fixture
    def second_student_token(self, second_student: User) -> str:
        return create_access_token(
            data={"sub": second_student.email, "role": second_student.role.value, "user_id": second_student.id}
        )

    @pytest.fixture
    def populated_exam_pool(self, client: TestClient, examiner_token: str) -> int:
        """
        Create a rich question pool (6 easy, 6 medium, 6 hard) in subject 'Distributed Systems',
        and configure an exam requiring 2 easy, 2 medium, 2 hard with randomize_questions=True.
        """
        headers = {"Authorization": f"Bearer {examiner_token}"}
        subject = "Distributed Systems"

        # Create 6 easy, 6 medium, 6 hard questions
        difficulties = ["easy", "medium", "hard"]
        for diff in difficulties:
            for i in range(6):
                q_payload = {
                    "subject": subject,
                    "question_text": f"Question {i+1} on {subject} ({diff})",
                    "question_type": "mcq",
                    "difficulty": diff,
                    "marks": 2.0,
                    "model_answer": f"Model answer for {diff} Q{i+1}",
                    "options": [
                        {"option_text": f"Option A for {diff} Q{i+1}", "is_correct": True},
                        {"option_text": f"Option B for {diff} Q{i+1}", "is_correct": False},
                        {"option_text": f"Option C for {diff} Q{i+1}", "is_correct": False},
                    ],
                }
                res = client.post("/questions", json=q_payload, headers=headers)
                assert res.status_code == 201

        now = datetime.now(timezone.utc)
        exam_payload = {
            "title": "Distributed Systems Comprehensive Exam",
            "subject": subject,
            "duration": 120,
            "total_questions": 6,
            "start_time": (now + timedelta(hours=1)).isoformat(),
            "end_time": (now + timedelta(hours=5)).isoformat(),
            "randomize_questions": True,
            "enable_negative_marking": True,
            "question_distribution": {
                "difficulty": {"easy": 2, "medium": 2, "hard": 2}
            },
            "is_published": True,
        }
        res_exam = client.post("/exams", json=exam_payload, headers=headers)
        assert res_exam.status_code == 201
        return res_exam.json()["id"]

    def test_deterministic_paper_generation_for_same_student(
        self, client: TestClient, populated_exam_pool: int, student_token: str
    ):
        """
        Verify that repeated paper requests by the same student return the EXACT same
        questions in the EXACT same sequence (idempotence on reconnect/refresh).
        """
        headers = {"Authorization": f"Bearer {student_token}"}
        exam_id = populated_exam_pool

        # First request to get paper
        res1 = client.get(f"/exams/{exam_id}/paper", headers=headers)
        assert res1.status_code == 200
        paper1 = res1.json()

        assert paper1["exam_id"] == exam_id
        assert paper1["total_questions"] == 6
        assert len(paper1["questions"]) == 6

        q_ids_1 = [q["id"] for q in paper1["questions"]]
        q_seqs_1 = [q["sequence"] for q in paper1["questions"]]

        # Second request (simulate candidate refreshing or reconnecting)
        res2 = client.get(f"/exams/{exam_id}/paper", headers=headers)
        assert res2.status_code == 200
        paper2 = res2.json()

        q_ids_2 = [q["id"] for q in paper2["questions"]]
        q_seqs_2 = [q["sequence"] for q in paper2["questions"]]

        # MUST be identical in order and question selection
        assert q_ids_1 == q_ids_2
        assert q_seqs_1 == q_seqs_2
        assert paper1["session_id"] == paper2["session_id"]

    def test_persistence_of_generated_questions_across_repeated_requests(
        self, client: TestClient, populated_exam_pool: int, student_token: str, db_session: Session
    ):
        """
        Verify that generated paper rows are persisted in the session_questions database table
        and remain stable without duplicate creation on subsequent requests.
        """
        headers = {"Authorization": f"Bearer {student_token}"}
        exam_id = populated_exam_pool

        # Generate paper
        res = client.get(f"/exams/{exam_id}/paper", headers=headers)
        assert res.status_code == 200
        session_id = res.json()["session_id"]

        # Directly query session_questions table in database
        persisted_sq = list(
            db_session.scalars(
                select(SessionQuestion)
                .where(SessionQuestion.session_id == session_id)
                .order_by(SessionQuestion.sequence.asc())
            ).all()
        )
        assert len(persisted_sq) == 6
        assert [sq.sequence for sq in persisted_sq] == [1, 2, 3, 4, 5, 6]

        # Call again
        res_repeat = client.get(f"/exams/{exam_id}/paper", headers=headers)
        assert res_repeat.status_code == 200

        # Query database again: count must NOT increase (no duplicate entries)
        persisted_after = list(
            db_session.scalars(
                select(SessionQuestion)
                .where(SessionQuestion.session_id == session_id)
            ).all()
        )
        assert len(persisted_after) == 6

    def test_different_student_paper_generation_when_pool_permits(
        self,
        client: TestClient,
        populated_exam_pool: int,
        student_token: str,
        second_student_token: str,
    ):
        """
        Verify that two different candidates receive distinct deterministic papers
        when the question pool has sufficient questions.
        """
        exam_id = populated_exam_pool

        # Candidate A generates paper
        res_a = client.get(f"/exams/{exam_id}/paper", headers={"Authorization": f"Bearer {student_token}"})
        assert res_a.status_code == 200
        paper_a = res_a.json()
        q_ids_a = [q["id"] for q in paper_a["questions"]]

        # Candidate B generates paper
        res_b = client.get(f"/exams/{exam_id}/paper", headers={"Authorization": f"Bearer {second_student_token}"})
        assert res_b.status_code == 200
        paper_b = res_b.json()
        q_ids_b = [q["id"] for q in paper_b["questions"]]

        # The session IDs must be distinct
        assert paper_a["session_id"] != paper_b["session_id"]

        # Because pool has 6 of each difficulty and 2 are sampled, and random seed depends on student_id,
        # the question sets or sequences between Candidate A and Candidate B should differ
        assert q_ids_a != q_ids_b

    def test_unauthorized_student_access_to_another_students_paper(
        self,
        client: TestClient,
        populated_exam_pool: int,
        student_token: str,
        second_student_token: str,
    ):
        """
        Verify that Candidate B cannot access Candidate A's session paper.
        """
        exam_id = populated_exam_pool

        # Student A gets paper
        res_a = client.get(f"/exams/{exam_id}/paper", headers={"Authorization": f"Bearer {student_token}"})
        assert res_a.status_code == 200
        session_a_id = res_a.json()["session_id"]

        # Student B attempts to access Student A's paper using session_a_id -> 403 Forbidden
        res_forbidden = client.get(
            f"/exams/{exam_id}/sessions/{session_a_id}/paper",
            headers={"Authorization": f"Bearer {second_student_token}"},
        )
        assert res_forbidden.status_code == 403
        assert "not authorized" in res_forbidden.json()["detail"].lower()

    def test_security_answers_omitted_from_student_paper(
        self, client: TestClient, populated_exam_pool: int, student_token: str
    ):
        """
        Verify that student paper responses strictly omit 'is_correct' on options
        and 'model_answer' on questions to prevent cheating.
        """
        headers = {"Authorization": f"Bearer {student_token}"}
        exam_id = populated_exam_pool

        res = client.get(f"/exams/{exam_id}/paper", headers=headers)
        assert res.status_code == 200
        paper = res.json()

        for q in paper["questions"]:
            # 'model_answer' must not be in student question response
            assert "model_answer" not in q

            # 'is_correct' must not be in any student option response
            for opt in q["options"]:
                assert "is_correct" not in opt
                assert "option_text" in opt
                assert "id" in opt


import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.enums import QuestionType, DifficultyLevel


class TestQuestionBankManagement:
    """Tests for Question Bank CRUD operations and validation rules."""

    def test_mcq_exactly_one_correct_option_validation(self, client: TestClient, examiner_token: str):
        """Verify that MCQ questions must have at least 2 options and exactly 1 correct option."""
        headers = {"Authorization": f"Bearer {examiner_token}"}

        # Case 1: MCQ with 0 correct options -> 422
        zero_correct_payload = {
            "subject": "Mathematics",
            "question_text": "What is 2 + 2?",
            "question_type": "mcq",
            "difficulty": "easy",
            "marks": 2.0,
            "options": [
                {"option_text": "3", "is_correct": False},
                {"option_text": "5", "is_correct": False},
            ],
        }
        res_zero = client.post("/questions", json=zero_correct_payload, headers=headers)
        assert res_zero.status_code == 422
        assert "exactly one correct option" in res_zero.text

        # Case 2: MCQ with 2 correct options -> 422
        two_correct_payload = {
            "subject": "Mathematics",
            "question_text": "What is 2 + 2?",
            "question_type": "mcq",
            "difficulty": "easy",
            "marks": 2.0,
            "options": [
                {"option_text": "4", "is_correct": True},
                {"option_text": "Four", "is_correct": True},
            ],
        }
        res_two = client.post("/questions", json=two_correct_payload, headers=headers)
        assert res_two.status_code == 422
        assert "exactly one correct option" in res_two.text

        # Case 3: MCQ with < 2 options -> 422
        one_opt_payload = {
            "subject": "Mathematics",
            "question_text": "What is 2 + 2?",
            "question_type": "mcq",
            "difficulty": "easy",
            "marks": 2.0,
            "options": [
                {"option_text": "4", "is_correct": True},
            ],
        }
        res_one = client.post("/questions", json=one_opt_payload, headers=headers)
        assert res_one.status_code == 422
        assert "at least two options" in res_one.text

        # Case 4: Valid MCQ with exactly 1 correct option -> 201
        valid_payload = {
            "subject": "Mathematics",
            "question_text": "What is 2 + 2?",
            "question_type": "mcq",
            "difficulty": "easy",
            "marks": 2.0,
            "negative_marks": 0.5,
            "options": [
                {"option_text": "3", "is_correct": False},
                {"option_text": "4", "is_correct": True},
                {"option_text": "5", "is_correct": False},
            ],
        }
        res_valid = client.post("/questions", json=valid_payload, headers=headers)
        assert res_valid.status_code == 201
        data = res_valid.json()
        assert data["id"] is not None
        assert data["subject"] == "Mathematics"
        assert len(data["options"]) == 3
        correct = [o for o in data["options"] if o["is_correct"]]
        assert len(correct) == 1
        assert correct[0]["option_text"] == "4"

    def test_multiselect_at_least_one_correct_validation(self, client: TestClient, examiner_token: str):
        """Verify that multi-select questions must have at least 1 correct option."""
        headers = {"Authorization": f"Bearer {examiner_token}"}

        # Case 1: 0 correct options -> 422
        zero_correct = {
            "subject": "Computer Science",
            "question_text": "Select prime numbers:",
            "question_type": "multi_select",
            "difficulty": "medium",
            "marks": 3.0,
            "options": [
                {"option_text": "4", "is_correct": False},
                {"option_text": "6", "is_correct": False},
            ],
        }
        res_zero = client.post("/questions", json=zero_correct, headers=headers)
        assert res_zero.status_code == 422
        assert "at least one correct option" in res_zero.text

        # Case 2: 1 correct option is valid for multi-select -> 201
        one_correct = {
            "subject": "Computer Science",
            "question_text": "Select prime numbers:",
            "question_type": "multi_select",
            "difficulty": "medium",
            "marks": 3.0,
            "options": [
                {"option_text": "2", "is_correct": True},
                {"option_text": "4", "is_correct": False},
            ],
        }
        res_one = client.post("/questions", json=one_correct, headers=headers)
        assert res_one.status_code == 201

        # Case 3: 2 or more correct options -> 201
        multi_correct = {
            "subject": "Computer Science",
            "question_text": "Select prime numbers:",
            "question_type": "multi_select",
            "difficulty": "medium",
            "marks": 4.0,
            "options": [
                {"option_text": "2", "is_correct": True},
                {"option_text": "3", "is_correct": True},
                {"option_text": "4", "is_correct": False},
                {"option_text": "5", "is_correct": True},
            ],
        }
        res_multi = client.post("/questions", json=multi_correct, headers=headers)
        assert res_multi.status_code == 201
        data = res_multi.json()
        correct = [o for o in data["options"] if o["is_correct"]]
        assert len(correct) == 3

    def test_image_upload_marks_validation(self, client: TestClient, examiner_token: str):
        """Verify image-upload questions require positive maximum marks."""
        headers = {"Authorization": f"Bearer {examiner_token}"}

        # Marks = 0 -> 422
        zero_marks = {
            "subject": "Architecture",
            "question_text": "Upload the circuit diagram",
            "question_type": "image_upload",
            "difficulty": "hard",
            "marks": 0.0,
        }
        res_zero = client.post("/questions", json=zero_marks, headers=headers)
        assert res_zero.status_code == 422

        # Negative marks -> 422
        negative_marks = {
            "subject": "Architecture",
            "question_text": "Upload the circuit diagram",
            "question_type": "image_upload",
            "difficulty": "hard",
            "marks": -5.0,
        }
        res_neg = client.post("/questions", json=negative_marks, headers=headers)
        assert res_neg.status_code == 422

        # Positive marks -> 201
        valid_img = {
            "subject": "Architecture",
            "question_text": "Upload the circuit diagram",
            "question_type": "image_upload",
            "difficulty": "hard",
            "marks": 10.0,
            "model_answer": "Expected a full bridge rectifier schematic",
        }
        res_valid = client.post("/questions", json=valid_img, headers=headers)
        assert res_valid.status_code == 201
        assert res_valid.json()["marks"] == 10.0
        assert res_valid.json()["model_answer"] == "Expected a full bridge rectifier schematic"

    def test_question_crud_and_retrieval(self, client: TestClient, examiner_token: str):
        """Verify full question CRUD operations and filtering."""
        headers = {"Authorization": f"Bearer {examiner_token}"}

        # 1. Create Short Answer Question
        short_q = {
            "subject": "Physics",
            "question_text": "State Newton's First Law of Motion",
            "question_type": "short_answer",
            "difficulty": "easy",
            "marks": 2.0,
            "model_answer": "An object remains at rest or in uniform motion unless acted upon by a net external force.",
        }
        create_res = client.post("/questions", json=short_q, headers=headers)
        assert create_res.status_code == 201
        q_id = create_res.json()["id"]

        # 2. Retrieve by ID
        get_res = client.get(f"/questions/{q_id}", headers=headers)
        assert get_res.status_code == 200
        assert get_res.json()["question_text"] == short_q["question_text"]
        assert get_res.json()["model_answer"] == short_q["model_answer"]

        # 3. List with filtering
        list_res = client.get("/questions?subject=Physics&difficulty=easy", headers=headers)
        assert list_res.status_code == 200
        items = list_res.json()
        assert len(items) >= 1
        assert any(q["id"] == q_id for q in items)

        # Filter by different subject returns empty or non-matching
        empty_res = client.get("/questions?subject=NonExistentSubject", headers=headers)
        assert empty_res.status_code == 200
        assert len(empty_res.json()) == 0

        # 4. Update question
        update_payload = {
            "question_text": "Updated: State Newton's First Law of Motion clearly",
            "marks": 3.0,
        }
        put_res = client.put(f"/questions/{q_id}", json=update_payload, headers=headers)
        assert put_res.status_code == 200
        assert put_res.json()["question_text"] == update_payload["question_text"]
        assert put_res.json()["marks"] == 3.0

        # 5. Delete question
        del_res = client.delete(f"/questions/{q_id}", headers=headers)
        assert del_res.status_code == 204

        # Verify 404 after deletion
        get_deleted = client.get(f"/questions/{q_id}", headers=headers)
        assert get_deleted.status_code == 404

    def test_unauthorized_question_management(self, client: TestClient, student_token: str):
        """Verify that students and unauthenticated users cannot manage questions."""
        # Unauthenticated request -> 401
        res_unauth = client.get("/questions")
        assert res_unauth.status_code == 401

        student_headers = {"Authorization": f"Bearer {student_token}"}

        payload = {
            "subject": "Hacking",
            "question_text": "Should students create questions?",
            "question_type": "short_answer",
            "marks": 5.0,
        }

        # Student POST /questions -> 403
        res_post = client.post("/questions", json=payload, headers=student_headers)
        assert res_post.status_code == 403

        # Student GET /questions -> 403
        res_get = client.get("/questions", headers=student_headers)
        assert res_get.status_code == 403

        # Student PUT /questions/1 -> 403
        res_put = client.put("/questions/1", json=payload, headers=student_headers)
        assert res_put.status_code == 403

        # Student DELETE /questions/1 -> 403
        res_del = client.delete("/questions/1", headers=student_headers)
        assert res_del.status_code == 403


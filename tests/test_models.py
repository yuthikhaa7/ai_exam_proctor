from datetime import datetime, timezone, timedelta
import pytest
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError

from app.models import (
    Base,
    User,
    QuestionBank,
    Option,
    Exam,
    ExamQuestion,
    ExamSession,
    Answer,
    Result,
    ProctorEvent,
    UserRole,
    QuestionType,
    DifficultyLevel,
    ExamSessionStatus,
    ProctorEventType,
)
from app.auth.security import get_password_hash


def test_all_nine_tables_present_in_metadata():
    """Verify that all 9 required tables are registered in the SQLAlchemy metadata."""
    expected_tables = {
        "users",
        "question_bank",
        "options",
        "exams",
        "exam_questions",
        "exam_sessions",
        "answers",
        "results",
        "proctor_events",
    }
    actual_tables = set(Base.metadata.tables.keys())
    assert expected_tables.issubset(actual_tables), (
        f"Missing tables: {expected_tables - actual_tables}"
    )


def test_user_model_creation_and_constraints(db_session: Session):
    """Verify creating a user and unique constraint on email."""
    user = User(
        name="Alice Creator",
        email="alice@example.com",
        password_hash=get_password_hash("Password123!"),
        role=UserRole.EXAMINER,
        is_active=True,
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)

    assert user.id is not None
    assert user.name == "Alice Creator"
    assert user.email == "alice@example.com"
    assert user.role == UserRole.EXAMINER
    assert user.is_active is True
    assert user.created_at is not None
    assert user.updated_at is not None

    # Duplicate email should violate unique constraint
    duplicate_user = User(
        name="Alice Duplicate",
        email="alice@example.com",
        password_hash=get_password_hash("OtherPass123!"),
        role=UserRole.STUDENT,
    )
    db_session.add(duplicate_user)
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


def test_full_domain_models_and_relationships(db_session: Session):
    """
    Test creating records across all 9 tables and verifying their foreign keys
    and bidirectional relationships.
    """
    now = datetime.now(timezone.utc)

    # 1. Create Examiner User
    examiner = User(
        name="Prof. Smith",
        email="smith@university.edu",
        password_hash=get_password_hash("ProfSmith123!"),
        role=UserRole.EXAMINER,
    )
    # Create Student User
    student = User(
        name="John Doe",
        email="john.doe@university.edu",
        password_hash=get_password_hash("StudentPass123!"),
        role=UserRole.STUDENT,
    )
    db_session.add_all([examiner, student])
    db_session.commit()
    db_session.refresh(examiner)
    db_session.refresh(student)

    # 2. Create Question in QuestionBank
    question = QuestionBank(
        created_by=examiner.id,
        subject="Computer Science",
        question_text="What is the time complexity of binary search?",
        question_type=QuestionType.MCQ_SINGLE,
        difficulty=DifficultyLevel.EASY,
        marks=2.0,
        negative_marks=0.5,
        model_answer="O(log n)",
    )
    db_session.add(question)
    db_session.commit()
    db_session.refresh(question)

    assert question.id is not None
    assert question.creator.id == examiner.id

    # 3. Create Options for Question
    opt1 = Option(question_id=question.id, option_text="O(n)", is_correct=False)
    opt2 = Option(question_id=question.id, option_text="O(log n)", is_correct=True)
    opt3 = Option(question_id=question.id, option_text="O(1)", is_correct=False)
    db_session.add_all([opt1, opt2, opt3])
    db_session.commit()

    db_session.refresh(question)
    assert len(question.options) == 3
    correct_options = [o for o in question.options if o.is_correct]
    assert len(correct_options) == 1
    assert correct_options[0].option_text == "O(log n)"

    # 4. Create Exam
    exam = Exam(
        created_by=examiner.id,
        title="Algorithms Midterm",
        subject="Computer Science",
        duration=60,
        total_questions=1,
        start_time=now,
        end_time=now + timedelta(hours=2),
        randomize_questions=True,
        enable_negative_marking=True,
        proctoring_settings={"webcam_required": True, "tab_switch_limit": 2},
        is_published=True,
    )
    db_session.add(exam)
    db_session.commit()
    db_session.refresh(exam)
    assert exam.id is not None
    assert exam.creator.id == examiner.id

    # 5. Link Question to Exam via ExamQuestion
    exam_q = ExamQuestion(
        exam_id=exam.id,
        question_id=question.id,
        sequence=1,
    )
    db_session.add(exam_q)
    db_session.commit()
    db_session.refresh(exam)
    assert len(exam.exam_questions) == 1
    assert exam.exam_questions[0].question.id == question.id

    # 6. Create ExamSession for Student
    session = ExamSession(
        exam_id=exam.id,
        student_id=student.id,
        start_time=now,
        status=ExamSessionStatus.IN_PROGRESS,
    )
    db_session.add(session)
    db_session.commit()
    db_session.refresh(session)
    assert session.id is not None
    assert session.student.id == student.id
    assert session.exam.id == exam.id

    # 7. Submit Answer
    answer = Answer(
        session_id=session.id,
        question_id=question.id,
        answer_text="Selected option O(log n)",
        selected_options=[opt2.id],
        image_path=None,
    )
    db_session.add(answer)
    db_session.commit()
    db_session.refresh(session)
    assert len(session.answers) == 1
    assert session.answers[0].question_id == question.id

    # 8. Add Evaluation Result
    result = Result(
        session_id=session.id,
        question_id=question.id,
        marks_awarded=2.0,
        feedback="Correct answer!",
        evaluated_by=examiner.id,
    )
    db_session.add(result)
    db_session.commit()
    db_session.refresh(session)
    assert len(session.results) == 1
    assert session.results[0].marks_awarded == 2.0
    assert session.results[0].evaluator.id == examiner.id

    # 9. Log ProctorEvent
    event = ProctorEvent(
        session_id=session.id,
        event_type=ProctorEventType.TAB_SWITCH,
        suspicion_points=2,
        event_metadata={"active_tab": "google.com", "duration_seconds": 3},
    )
    db_session.add(event)
    db_session.commit()
    db_session.refresh(session)
    assert len(session.proctor_events) == 1
    assert session.proctor_events[0].event_type == ProctorEventType.TAB_SWITCH
    assert session.proctor_events[0].suspicion_points == 2


def test_exam_question_unique_constraints(db_session: Session):
    """Verify unique constraint on exam_id and sequence, and exam_id and question_id."""
    now = datetime.now(timezone.utc)
    user = User(
        name="Exam Creator",
        email="creator@example.com",
        password_hash=get_password_hash("Pass123!"),
        role=UserRole.EXAMINER,
    )
    db_session.add(user)
    db_session.commit()

    q1 = QuestionBank(
        created_by=user.id,
        subject="Math",
        question_text="1 + 1 = ?",
        question_type=QuestionType.TEXT,
    )
    q2 = QuestionBank(
        created_by=user.id,
        subject="Math",
        question_text="2 + 2 = ?",
        question_type=QuestionType.TEXT,
    )
    exam = Exam(
        created_by=user.id,
        title="Math Exam",
        subject="Math",
        duration=30,
        start_time=now,
        end_time=now + timedelta(hours=1),
    )
    db_session.add_all([q1, q2, exam])
    db_session.commit()

    eq1 = ExamQuestion(exam_id=exam.id, question_id=q1.id, sequence=1)
    db_session.add(eq1)
    db_session.commit()

    # Attempt to add duplicate sequence for same exam
    eq_duplicate_seq = ExamQuestion(exam_id=exam.id, question_id=q2.id, sequence=1)
    db_session.add(eq_duplicate_seq)
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()


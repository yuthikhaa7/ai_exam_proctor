from typing import List, Optional
from fastapi import HTTPException, status
from sqlalchemy.orm import Session
from sqlalchemy import select, func

from app.models.question import QuestionBank, Option
from app.models.enums import QuestionType, DifficultyLevel
from app.schemas.question import QuestionCreate, QuestionUpdate


def create_question(db: Session, question_in: QuestionCreate, creator_id: int) -> QuestionBank:
    """Create a new question in the question bank along with any associated options."""
    db_question = QuestionBank(
        created_by=creator_id,
        subject=question_in.subject.strip(),
        question_text=question_in.question_text.strip(),
        question_type=question_in.question_type,
        difficulty=question_in.difficulty,
        marks=question_in.marks,
        negative_marks=question_in.negative_marks,
        model_answer=question_in.model_answer.strip() if question_in.model_answer else None,
    )
    db.add(db_question)
    db.flush()  # Flush to populate db_question.id

    if question_in.options:
        for opt in question_in.options:
            db_opt = Option(
                question_id=db_question.id,
                option_text=opt.option_text.strip(),
                is_correct=opt.is_correct,
            )
            db.add(db_opt)

    db.commit()
    db.refresh(db_question)
    return db_question


def list_questions(
    db: Session,
    subject: Optional[str] = None,
    difficulty: Optional[DifficultyLevel] = None,
    question_type: Optional[QuestionType] = None,
    skip: int = 0,
    limit: int = 50,
) -> List[QuestionBank]:
    """List questions from question bank with optional filters and pagination."""
    stmt = select(QuestionBank)
    if subject:
        stmt = stmt.where(QuestionBank.subject.ilike(f"%{subject.strip()}%"))
    if difficulty:
        stmt = stmt.where(QuestionBank.difficulty == difficulty)
    if question_type:
        stmt = stmt.where(QuestionBank.question_type == question_type)

    stmt = stmt.offset(skip).limit(limit)
    return list(db.scalars(stmt).unique().all())


def get_question(db: Session, question_id: int) -> QuestionBank:
    """Retrieve a single question by ID or raise 404."""
    stmt = select(QuestionBank).where(QuestionBank.id == question_id)
    question = db.scalar(stmt)
    if not question:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Question with ID {question_id} not found"
        )
    return question


def update_question(db: Session, question_id: int, question_in: QuestionUpdate) -> QuestionBank:
    """Update an existing question and its options."""
    question = get_question(db, question_id)

    update_data = question_in.model_dump(exclude_unset=True)

    # Update simple scalar fields
    for field in ("subject", "question_text", "question_type", "difficulty", "marks", "negative_marks", "model_answer"):
        if field in update_data and update_data[field] is not None:
            setattr(question, field, update_data[field])

    # If options are explicitly provided, replace them
    if "options" in update_data and update_data["options"] is not None:
        # Clear existing options
        question.options.clear()
        db.flush()

        for opt_data in update_data["options"]:
            new_opt = Option(
                question_id=question.id,
                option_text=opt_data["option_text"].strip(),
                is_correct=opt_data["is_correct"],
            )
            db.add(new_opt)

    db.commit()
    db.refresh(question)
    return question


def delete_question(db: Session, question_id: int) -> None:
    """Delete a question by ID or raise 404."""
    question = get_question(db, question_id)
    db.delete(question)
    db.commit()


def count_available_questions(
    db: Session,
    subject: str,
    difficulty: Optional[DifficultyLevel] = None,
    question_type: Optional[QuestionType] = None,
) -> int:
    """Count eligible questions in QuestionBank matching subject and optional difficulty/type."""
    stmt = select(func.count(QuestionBank.id)).where(QuestionBank.subject.ilike(subject.strip()))
    if difficulty:
        stmt = stmt.where(QuestionBank.difficulty == difficulty)
    if question_type:
        stmt = stmt.where(QuestionBank.question_type == question_type)
    return db.scalar(stmt) or 0


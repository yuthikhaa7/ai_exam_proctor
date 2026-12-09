from typing import List, Optional
from fastapi import APIRouter, Depends, status, Query
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.user import User
from app.models.enums import DifficultyLevel, QuestionType
from app.schemas.question import (
    QuestionCreate,
    QuestionUpdate,
    QuestionResponse,
)
from app.auth.dependencies import require_examiner_or_admin
from app.services.question_service import (
    create_question,
    list_questions,
    get_question,
    update_question,
    delete_question,
)

router = APIRouter(prefix="/questions", tags=["Question Bank Management"])


@router.post(
    "",
    response_model=QuestionResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new question in the question bank",
)
def create_new_question(
    question_in: QuestionCreate,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> QuestionResponse:
    """
    Create a new question with options, subject, marks, difficulty, and model answer.
    Restricted to authorized Examiners and Administrators.
    """
    question = create_question(db=db, question_in=question_in, creator_id=current_user.id)
    return QuestionResponse.model_validate(question)


@router.get(
    "",
    response_model=List[QuestionResponse],
    summary="List questions with optional subject, difficulty, and question-type filtering",
)
def get_questions_list(
    subject: Optional[str] = Query(default=None, description="Filter by subject"),
    difficulty: Optional[DifficultyLevel] = Query(default=None, description="Filter by difficulty"),
    question_type: Optional[QuestionType] = Query(default=None, description="Filter by question type"),
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=100),
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> List[QuestionResponse]:
    """
    List questions with filtering and pagination.
    Restricted to authorized Examiners and Administrators.
    """
    questions = list_questions(
        db=db,
        subject=subject,
        difficulty=difficulty,
        question_type=question_type,
        skip=skip,
        limit=limit,
    )
    return [QuestionResponse.model_validate(q) for q in questions]


@router.get(
    "/{id}",
    response_model=QuestionResponse,
    summary="Retrieve a question by ID",
)
def get_single_question(
    id: int,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> QuestionResponse:
    """Retrieve full details of a single question, including options and model answer."""
    question = get_question(db=db, question_id=id)
    return QuestionResponse.model_validate(question)


@router.put(
    "/{id}",
    response_model=QuestionResponse,
    summary="Update a question by ID",
)
def update_existing_question(
    id: int,
    question_in: QuestionUpdate,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> QuestionResponse:
    """Update question content, marks, difficulty, question type, or options."""
    question = update_question(db=db, question_id=id, question_in=question_in)
    return QuestionResponse.model_validate(question)


@router.delete(
    "/{id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a question from the question bank",
)
def delete_existing_question(
    id: int,
    current_user: User = Depends(require_examiner_or_admin),
    db: Session = Depends(get_db),
) -> None:
    """Delete a question and its associated options."""
    delete_question(db=db, question_id=id)


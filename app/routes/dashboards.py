from typing import Any
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from sqlalchemy import select, func

from app.database.session import get_db
from app.models.user import User
from app.models.enums import UserRole
from app.models.exam import Exam
from app.models.question import QuestionBank
from app.models.session import ExamSession
from app.schemas.dashboard import DashboardResponse
from app.schemas.user import UserResponse
from app.auth.dependencies import require_student, require_examiner, require_admin

router = APIRouter(tags=["Role-based Dashboards"])


@router.get("/student/dashboard", response_model=DashboardResponse)
def student_dashboard(
    current_user: User = Depends(require_student),
    db: Session = Depends(get_db)
) -> Any:
    """
    Student-exclusive dashboard.
    Returns student profile and relevant exam session statistics.
    """
    sessions_count = db.scalar(
        select(func.count(ExamSession.id)).where(ExamSession.student_id == current_user.id)
    ) or 0

    return DashboardResponse(
        message="Welcome to the Student Dashboard",
        role=current_user.role.value,
        user=UserResponse.model_validate(current_user),
        metrics={
            "enrolled_exams": sessions_count,
            "proctored_sessions": sessions_count,
        }
    )


@router.get("/examiner/dashboard", response_model=DashboardResponse)
def examiner_dashboard(
    current_user: User = Depends(require_examiner),
    db: Session = Depends(get_db)
) -> Any:
    """
    Examiner-exclusive dashboard.
    Returns examiner profile, managed questions count, and authored exams count.
    """
    questions_count = db.scalar(
        select(func.count(QuestionBank.id)).where(QuestionBank.created_by == current_user.id)
    ) or 0
    exams_count = db.scalar(
        select(func.count(Exam.id)).where(Exam.created_by == current_user.id)
    ) or 0

    return DashboardResponse(
        message="Welcome to the Examiner Dashboard",
        role=current_user.role.value,
        user=UserResponse.model_validate(current_user),
        metrics={
            "questions_created": questions_count,
            "exams_created": exams_count,
        }
    )


@router.get("/admin/dashboard", response_model=DashboardResponse)
def admin_dashboard(
    current_user: User = Depends(require_admin),
    db: Session = Depends(get_db)
) -> Any:
    """
    Administrator-exclusive dashboard.
    Returns system-wide metrics across all users, exams, and proctoring sessions.
    """
    total_users = db.scalar(select(func.count(User.id))) or 0
    total_exams = db.scalar(select(func.count(Exam.id))) or 0
    total_sessions = db.scalar(select(func.count(ExamSession.id))) or 0

    return DashboardResponse(
        message="Welcome to the Administrator Dashboard",
        role=current_user.role.value,
        user=UserResponse.model_validate(current_user),
        metrics={
            "total_users": total_users,
            "total_exams": total_exams,
            "total_sessions": total_sessions,
        }
    )


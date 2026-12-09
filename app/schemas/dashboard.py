from typing import Dict, Any, List
from pydantic import BaseModel
from app.schemas.user import UserResponse


class DashboardResponse(BaseModel):
    message: str
    role: str
    user: UserResponse
    metrics: Dict[str, Any]


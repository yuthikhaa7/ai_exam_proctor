from datetime import datetime
from typing import Optional, Any, Dict, List
from pydantic import BaseModel, ConfigDict, Field, field_validator
from app.models.enums import ExamSessionStatus, ProctorEventType, ProctorReviewStatus, ReevaluationStatus


class ExamSessionCreate(BaseModel):
    exam_id: int


class ExamSessionResponse(BaseModel):
    id: int
    exam_id: int
    student_id: int
    start_time: datetime
    end_time: Optional[datetime] = None
    status: ExamSessionStatus
    submission_status: str = "not_submitted"
    total_score: Optional[float] = None
    suspicion_score: int = 0
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class AnswerCreate(BaseModel):
    question_id: int
    answer_text: Optional[str] = None
    selected_options: Optional[Any] = None
    image_path: Optional[str] = None


class AnswerResponse(BaseModel):
    id: int
    session_id: int
    question_id: int
    answer_text: Optional[str] = None
    selected_options: Optional[Any] = None
    image_path: Optional[str] = None
    submitted_at: datetime

    model_config = ConfigDict(from_attributes=True)


class ResultCreate(BaseModel):
    session_id: int
    question_id: int
    marks_awarded: float = 0.0
    feedback: Optional[str] = None


class ResultResponse(BaseModel):
    id: int
    session_id: int
    question_id: int
    marks_awarded: float
    feedback: Optional[str] = None
    ai_suggested_marks: Optional[float] = None
    ai_feedback: Optional[str] = None
    ai_justification: Optional[str] = None
    ai_key_points_matched: Optional[Any] = None
    ai_key_points_missed: Optional[Any] = None
    ai_rubric_scores: Optional[Dict[str, Any]] = None
    rubric_scores: Optional[Dict[str, Any]] = None
    diagram_annotations: Optional[Dict[str, Any]] = None
    is_finalized: bool = False
    evaluated_by: Optional[int] = None
    evaluated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class SessionQuestionResponse(BaseModel):
    id: int
    session_id: int
    question_id: int
    sequence: int
    time_spent_seconds: int = 0

    model_config = ConfigDict(from_attributes=True)


_PROCTOR_EVENT_ALIASES = {
    "gaze_away": "gaze_deviation",
    "fullscreen_exit": "full_screen_exit",
    "audio_anomaly": "voice_detected",
}


class ProctorEventCreate(BaseModel):
    event_type: ProctorEventType
    suspicion_points: int = Field(default=1, ge=1)
    question_id: Optional[int] = None
    event_metadata: Optional[Dict[str, Any]] = None

    @field_validator("event_type", mode="before")
    @classmethod
    def normalize_event_type(cls, v: Any) -> Any:
        if isinstance(v, str):
            lowered = v.strip().lower()
            return _PROCTOR_EVENT_ALIASES.get(lowered, lowered)
        return v


class ProctorEventResponse(BaseModel):
    id: int
    session_id: int
    event_type: ProctorEventType
    suspicion_points: int
    timestamp: datetime
    event_metadata: Optional[Dict[str, Any]] = None
    warning_count: Optional[int] = None
    warning_limit: Optional[int] = None
    proctor_warning_counts: Optional[Dict[str, int]] = None
    session_terminated: bool = False
    session_status: Optional[ExamSessionStatus] = None
    termination_reason: Optional[str] = None
    terminated_activity: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class StartExamRequest(BaseModel):
    consent_accepted: Optional[bool] = None
    precheck_metadata: Optional[Dict[str, Any]] = None


class PrecheckStatusResponse(BaseModel):
    has_session: bool
    session_id: Optional[int] = None
    exam_id: int
    session_status: Optional[ExamSessionStatus] = None
    submission_status: Optional[str] = None
    consent_accepted: bool = False
    consent_accepted_at: Optional[datetime] = None
    proctor_warning_counts: Dict[str, int] = Field(default_factory=dict)
    termination_reason: Optional[str] = None
    terminated_activity: Optional[str] = None


class ExamSessionStartResponse(BaseModel):
    session_id: int
    exam_id: int
    student_id: int
    started_at: datetime
    expires_at: datetime
    server_time: datetime
    remaining_seconds: int
    session_status: ExamSessionStatus
    submission_status: str
    session_token: str
    consent_accepted_at: Optional[datetime] = None
    proctor_warning_counts: Dict[str, int] = Field(default_factory=dict)
    termination_reason: Optional[str] = None
    terminated_activity: Optional[str] = None
    paper: Optional[Dict[str, Any]] = None

    model_config = ConfigDict(from_attributes=True)


class ExamSessionStatusResponse(BaseModel):
    session_id: int
    exam_id: int
    started_at: datetime
    expires_at: datetime
    server_time: datetime
    remaining_seconds: int
    session_status: ExamSessionStatus
    submission_status: str
    proctor_warning_counts: Dict[str, int] = Field(default_factory=dict)
    termination_reason: Optional[str] = None
    terminated_activity: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class SubmitAnswerRequest(BaseModel):
    question_id: int
    selected_options: Optional[List[int]] = None
    answer_text: Optional[str] = None
    client_timestamp: Optional[datetime] = None
    time_spent_seconds: Optional[int] = Field(default=None, ge=0)


class ExamSubmitRequest(BaseModel):
    client_submitted_at: Optional[datetime] = None
    buffered_answers: Optional[List[SubmitAnswerRequest]] = None


class ProctorReviewRequest(BaseModel):
    review_status: ProctorReviewStatus
    review_notes: Optional[str] = None


class ReevaluationCreateRequest(BaseModel):
    question_id: int
    reason: str = Field(..., min_length=3, max_length=2000)


class ReevaluationResolveRequest(BaseModel):
    action: str = Field(..., pattern="^(approve|reject)$")
    new_marks: Optional[float] = Field(default=None, ge=0.0)
    new_feedback: Optional[str] = None
    resolution_notes: str = Field(..., min_length=2, max_length=2000)


class AnswerDetailResponse(BaseModel):
    id: int
    session_id: int
    question_id: int
    answer_text: Optional[str] = None
    selected_options: Optional[Any] = None
    image_path: Optional[str] = None
    thumbnail_path: Optional[str] = None
    extracted_text: Optional[str] = None
    submitted_at: datetime

    model_config = ConfigDict(from_attributes=True)


class ExamSubmitResponse(BaseModel):
    session_id: int
    exam_id: int
    student_id: int
    status: ExamSessionStatus
    submission_status: str
    submitted_at: datetime
    total_questions: int
    attempted_questions: int
    objective_score: float
    total_objective_marks: float
    results: List[ResultResponse] = []
    message: str = "Exam submitted successfully"

    model_config = ConfigDict(from_attributes=True)



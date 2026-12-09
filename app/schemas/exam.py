from datetime import datetime
from typing import Dict, Any, List, Optional
from pydantic import BaseModel, ConfigDict, Field, model_validator
from app.schemas.question import StudentQuestionResponse


class ExamQuestionCreate(BaseModel):
    question_id: int
    sequence: int = Field(default=1, ge=1)


class ExamQuestionResponse(BaseModel):
    id: int
    exam_id: int
    question_id: int
    sequence: int

    model_config = ConfigDict(from_attributes=True)


class ProctoringSettings(BaseModel):
    gaze_sensitivity: float = Field(default=0.5, ge=0.0, le=1.0, description="Gaze deviation sensitivity (0.0 to 1.0)")
    tab_switch_warning_threshold: int = Field(default=3, ge=1, description="Tab switch warning limit threshold")
    webcam_required: bool = Field(default=True, description="Whether webcam monitoring is mandatory")

    model_config = ConfigDict(extra="allow")


class QuestionSelectionConfig(BaseModel):
    difficulty_distribution: Optional[Dict[str, int]] = Field(
        default=None,
        description="Distribution of difficulty: e.g. {'easy': 2, 'medium': 3, 'hard': 1}"
    )
    type_distribution: Optional[Dict[str, int]] = Field(
        default=None,
        description="Distribution of question types: e.g. {'mcq': 4, 'short_answer': 2}"
    )
    total_questions: Optional[int] = Field(default=None, ge=0)
    question_ids: Optional[List[int]] = Field(default=None, description="Explicit question IDs to include in the exam")

    @model_validator(mode="after")
    def validate_distributions(self) -> "QuestionSelectionConfig":
        diff_dist = self.difficulty_distribution
        type_dist = self.type_distribution

        if diff_dist is not None:
            valid_difficulties = {"easy", "medium", "hard"}
            for k, count in diff_dist.items():
                if k.lower() not in valid_difficulties:
                    raise ValueError(f"Invalid difficulty '{k}'. Allowed: {list(valid_difficulties)}")
                if count < 0:
                    raise ValueError(f"Difficulty count for '{k}' must be non-negative")
            diff_sum = sum(diff_dist.values())
            if self.total_questions is not None and self.total_questions != diff_sum:
                raise ValueError(
                    f"Difficulty distribution sum ({diff_sum}) does not match total_questions ({self.total_questions})"
                )
            if self.total_questions is None:
                self.total_questions = diff_sum

        if type_dist is not None:
            for k, count in type_dist.items():
                if count < 0:
                    raise ValueError(f"Type count for '{k}' must be non-negative")
            type_sum = sum(type_dist.values())
            if self.total_questions is not None and self.total_questions != type_sum:
                raise ValueError(
                    f"Question-type distribution sum ({type_sum}) does not match total_questions ({self.total_questions})"
                )
            if self.total_questions is None:
                self.total_questions = type_sum

        return self


class ExamBase(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    subject: str = Field(..., min_length=1, max_length=100)
    duration: int = Field(..., gt=0, description="Duration in minutes (must be > 0)")
    total_questions: int = Field(default=0, ge=0)
    start_time: datetime
    end_time: datetime
    randomize_questions: bool = False
    enable_negative_marking: bool = False
    enable_partial_marking: bool = False
    proctoring_settings: Dict[str, Any] = Field(default_factory=dict)
    question_distribution: Optional[Dict[str, Any]] = None
    is_published: bool = False
    results_published: bool = False

    @model_validator(mode="after")
    def validate_exam_timings_and_config(self) -> "ExamBase":
        # Start time must be strictly before end time
        if self.start_time >= self.end_time:
            raise ValueError("Examination start_time must be strictly earlier than end_time")

        # Window duration check
        window_minutes = (self.end_time - self.start_time).total_seconds() / 60.0
        if window_minutes < self.duration:
            raise ValueError(
                f"Examination window ({window_minutes:.0f} mins) is shorter than exam duration ({self.duration} mins)"
            )

        # Validate question_distribution if present
        if self.question_distribution:
            diff_dist = self.question_distribution.get("difficulty")
            if diff_dist:
                valid_difficulties = {"easy", "medium", "hard"}
                for k, v in diff_dist.items():
                    if k.lower() not in valid_difficulties:
                        raise ValueError(f"Invalid difficulty '{k}' in distribution")
                    if v < 0:
                        raise ValueError(f"Difficulty count for '{k}' must be non-negative")
                diff_sum = sum(diff_dist.values())
                if self.total_questions > 0 and diff_sum != self.total_questions:
                    raise ValueError(
                        f"Difficulty distribution sum ({diff_sum}) does not match total_questions ({self.total_questions})"
                    )

        return self


class ExamCreate(ExamBase):
    pass


class ExamUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    subject: Optional[str] = Field(default=None, min_length=1, max_length=100)
    duration: Optional[int] = Field(default=None, gt=0)
    total_questions: Optional[int] = Field(default=None, ge=0)
    start_time: Optional[datetime] = None
    end_time: Optional[datetime] = None
    randomize_questions: Optional[bool] = None
    enable_negative_marking: Optional[bool] = None
    enable_partial_marking: Optional[bool] = None
    proctoring_settings: Optional[Dict[str, Any]] = None
    question_distribution: Optional[Dict[str, Any]] = None
    is_published: Optional[bool] = None
    results_published: Optional[bool] = None

    @model_validator(mode="after")
    def validate_update_timings(self) -> "ExamUpdate":
        if self.start_time is not None and self.end_time is not None:
            if self.start_time >= self.end_time:
                raise ValueError("Examination start_time must be strictly earlier than end_time")
            if self.duration is not None:
                window_minutes = (self.end_time - self.start_time).total_seconds() / 60.0
                if window_minutes < self.duration:
                    raise ValueError("Examination window is shorter than exam duration")
        return self


class ExamResponse(ExamBase):
    id: int
    created_by: int
    created_at: datetime
    updated_at: datetime
    exam_questions: List[ExamQuestionResponse] = []

    model_config = ConfigDict(from_attributes=True)


class StudentPaperResponse(BaseModel):
    exam_id: int
    exam_title: str
    subject: str
    duration: int
    total_questions: int
    session_id: int
    questions: List[StudentQuestionResponse]

    model_config = ConfigDict(from_attributes=True)

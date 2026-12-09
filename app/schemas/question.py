from datetime import datetime
from typing import List, Optional
from pydantic import BaseModel, ConfigDict, Field, model_validator
from app.models.enums import QuestionType, DifficultyLevel


class OptionBase(BaseModel):
    option_text: str = Field(..., min_length=1, description="Option display text")
    is_correct: bool = Field(default=False, description="Whether this option is correct")


class OptionCreate(OptionBase):
    pass


class OptionResponse(OptionBase):
    id: int
    question_id: int

    model_config = ConfigDict(from_attributes=True)


class StudentOptionResponse(BaseModel):
    id: int
    question_id: int
    option_text: str

    model_config = ConfigDict(from_attributes=True)


class QuestionBase(BaseModel):
    subject: str = Field(..., min_length=1, max_length=100)
    question_text: str = Field(..., min_length=1)
    question_type: QuestionType
    difficulty: DifficultyLevel = DifficultyLevel.MEDIUM
    marks: float = Field(default=1.0, gt=0, description="Maximum marks for the question (must be > 0)")
    negative_marks: float = Field(default=0.0, ge=0, description="Negative marks deducted (must be >= 0)")
    model_answer: Optional[str] = None


class QuestionCreate(QuestionBase):
    options: Optional[List[OptionCreate]] = None

    @model_validator(mode="after")
    def validate_question_rules(self) -> "QuestionCreate":
        q_type = self.question_type
        opts = self.options or []

        # Validate MCQ: must have options and exactly 1 correct option
        if q_type in (QuestionType.MCQ, QuestionType.MCQ_SINGLE):
            if not opts or len(opts) < 2:
                raise ValueError("MCQ questions must include at least two options")
            correct_count = sum(1 for o in opts if o.is_correct)
            if correct_count != 1:
                raise ValueError("MCQ must have exactly one correct option")

        # Validate Multi-select: must have options and at least 1 correct option
        elif q_type in (QuestionType.MULTI_SELECT, QuestionType.MCQ_MULTIPLE):
            if not opts or len(opts) < 2:
                raise ValueError("Multi-select questions must include at least two options")
            correct_count = sum(1 for o in opts if o.is_correct)
            if correct_count < 1:
                raise ValueError("Multi-select must have at least one correct option")

        # Validate Image upload: maximum marks must be defined (> 0)
        elif q_type == QuestionType.IMAGE_UPLOAD:
            if self.marks is None or self.marks <= 0:
                raise ValueError("Image-upload questions must have maximum marks defined (marks > 0)")

        # Short answer and Long answer questions
        elif q_type in (QuestionType.SHORT_ANSWER, QuestionType.LONG_ANSWER, QuestionType.TEXT, QuestionType.SUBJECTIVE, QuestionType.CODING):
            if self.marks is None or self.marks <= 0:
                raise ValueError("Questions must have maximum marks defined (marks > 0)")

        return self


class QuestionUpdate(BaseModel):
    subject: Optional[str] = Field(default=None, min_length=1, max_length=100)
    question_text: Optional[str] = Field(default=None, min_length=1)
    question_type: Optional[QuestionType] = None
    difficulty: Optional[DifficultyLevel] = None
    marks: Optional[float] = Field(default=None, gt=0)
    negative_marks: Optional[float] = Field(default=None, ge=0)
    model_answer: Optional[str] = None
    options: Optional[List[OptionCreate]] = None

    @model_validator(mode="after")
    def validate_update_rules(self) -> "QuestionUpdate":
        if self.question_type is not None and self.options is not None:
            q_type = self.question_type
            opts = self.options
            if q_type in (QuestionType.MCQ, QuestionType.MCQ_SINGLE):
                if not opts or len(opts) < 2:
                    raise ValueError("MCQ questions must include at least two options")
                if sum(1 for o in opts if o.is_correct) != 1:
                    raise ValueError("MCQ must have exactly one correct option")
            elif q_type in (QuestionType.MULTI_SELECT, QuestionType.MCQ_MULTIPLE):
                if not opts or len(opts) < 2:
                    raise ValueError("Multi-select questions must include at least two options")
                if sum(1 for o in opts if o.is_correct) < 1:
                    raise ValueError("Multi-select must have at least one correct option")
        return self


class QuestionResponse(QuestionBase):
    id: int
    created_by: int
    created_at: datetime
    updated_at: datetime
    options: List[OptionResponse] = []

    model_config = ConfigDict(from_attributes=True)


class StudentQuestionResponse(BaseModel):
    id: int
    subject: str
    question_text: str
    question_type: QuestionType
    difficulty: DifficultyLevel
    marks: float
    negative_marks: float
    sequence: Optional[int] = None
    options: List[StudentOptionResponse] = []

    model_config = ConfigDict(from_attributes=True)

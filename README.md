# AI-Based Intelligent Examination Platform with Automated Proctoring & Candidate Performance Analysis
## Weeks 1–2: Backend Foundation, Authentication, Question Bank & Examination Paper Generation

A production-grade Python backend built with **FastAPI**, **PostgreSQL**, **SQLAlchemy 2.x**, **Alembic**, **Pydantic v2**, **Argon2** password hashing (via `pwdlib`), and **JWT** (via `python-jose`).

---

## 1. Technology Stack

- **Runtime:** Python 3.11+ (Tested on Python 3.13)
- **Framework:** FastAPI
- **Database Engine:** PostgreSQL via SQLAlchemy 2.x ORM
- **Migration Engine:** Alembic
- **Validation & Schemas:** Pydantic v2 & Pydantic Settings
- **Password Hashing:** Argon2id via `pwdlib[argon2]`
- **Authentication:** JWT (JSON Web Tokens) via `python-jose`
- **Testing:** Pytest & HTTPX TestClient

---

## 2. Database Design & Models (10 Tables)

The database models are implemented using modern SQLAlchemy 2.0 mapped columns and type annotations with UTC timestamps and integer primary keys.

```mermaid
erDiagram
    users ||--o{ question_bank : creates
    users ||--o{ exams : authors
    users ||--o{ exam_sessions : participates
    users ||--o{ results : evaluates
    question_bank ||--o{ options : contains
    question_bank ||--o{ exam_questions : included_in
    question_bank ||--o{ session_questions : assigned_in
    exams ||--o{ exam_questions : contains
    exams ||--o{ exam_sessions : has_sessions
    exam_sessions ||--o{ session_questions : generates
    exam_sessions ||--o{ answers : submits
    exam_sessions ||--o{ results : generates
    exam_sessions ||--o{ proctor_events : logs
```

### Table Specifications:

1. **`users`**
   - `id`: Integer Primary Key (Autoincrement)
   - `name`: String(100), non-null
   - `email`: String(255), unique, indexed
   - `password_hash`: String(255), Argon2id hash
   - `role`: Enum (`student`, `examiner`, `admin`), indexed
   - `is_active`: Boolean, default True
   - `created_at`, `updated_at`: DateTime (UTC with timezone)

2. **`question_bank`**
   - `id`: Integer Primary Key
   - `created_by`: Integer, FK `users.id` (CASCADE)
   - `subject`: String(100), indexed
   - `question_text`: Text
   - `question_type`: Enum (`mcq`, `multi_select`, `short_answer`, `long_answer`, `image_upload`, plus legacy aliases `mcq_single`, `mcq_multiple`, `text`, `coding`, `subjective`)
   - `difficulty`: Enum (`easy`, `medium`, `hard`)
   - `marks`: Float, default 1.0 (validated > 0)
   - `negative_marks`: Float, default 0.0 (validated >= 0)
   - `model_answer`: Text, nullable
   - `created_at`, `updated_at`: DateTime (UTC)

3. **`options`**
   - `id`: Integer Primary Key
   - `question_id`: Integer, FK `question_bank.id` (CASCADE)
   - `option_text`: Text
   - `is_correct`: Boolean, default False

4. **`exams`**
   - `id`: Integer Primary Key
   - `created_by`: Integer, FK `users.id` (CASCADE)
   - `title`: String(200), indexed
   - `subject`: String(100), indexed
   - `duration`: Integer (in minutes, validated > 0)
   - `total_questions`: Integer, default 0
   - `start_time`: DateTime (UTC)
   - `end_time`: DateTime (UTC)
   - `randomize_questions`: Boolean, default False
   - `enable_negative_marking`: Boolean, default False
   - `proctoring_settings`: JSON (e.g., gaze sensitivity, tab switch limits, webcam required)
   - `question_distribution`: JSON (difficulty and question-type distribution rules)
   - `is_published`: Boolean, default False
   - `created_at`, `updated_at`: DateTime (UTC)

5. **`exam_questions`**
   - `id`: Integer Primary Key
   - `exam_id`: Integer, FK `exams.id` (CASCADE)
   - `question_id`: Integer, FK `question_bank.id` (CASCADE)
   - `sequence`: Integer, default 1
   - Constraints: `UNIQUE(exam_id, question_id)`, `UNIQUE(exam_id, sequence)`

6. **`exam_sessions`**
   - `id`: Integer Primary Key
   - `exam_id`: Integer, FK `exams.id` (CASCADE)
   - `student_id`: Integer, FK `users.id` (CASCADE)
   - `start_time`: DateTime (UTC)
   - `end_time`: DateTime (UTC), nullable
   - `status`: Enum (`in_progress`, `completed`, `terminated`, `timed_out`)
   - Constraint: `UNIQUE(exam_id, student_id)`
   - `created_at`, `updated_at`: DateTime (UTC)

7. **`session_questions`** *(Week 2)*
   - `id`: Integer Primary Key
   - `session_id`: Integer, FK `exam_sessions.id` (CASCADE)
   - `question_id`: Integer, FK `question_bank.id` (CASCADE)
   - `sequence`: Integer, default 1
   - Constraints: `UNIQUE(session_id, question_id)`, `UNIQUE(session_id, sequence)`

8. **`answers`**
   - `id`: Integer Primary Key
   - `session_id`: Integer, FK `exam_sessions.id` (CASCADE)
   - `question_id`: Integer, FK `question_bank.id` (CASCADE)
   - `answer_text`: Text, nullable
   - `selected_options`: JSON (selected option IDs for MCQ)
   - `image_path`: String(500), nullable
   - `submitted_at`: DateTime (UTC)
   - Constraint: `UNIQUE(session_id, question_id)`

9. **`results`**
   - `id`: Integer Primary Key
   - `session_id`: Integer, FK `exam_sessions.id` (CASCADE)
   - `question_id`: Integer, FK `question_bank.id` (CASCADE)
   - `marks_awarded`: Float, default 0.0
   - `feedback`: Text, nullable
   - `evaluated_by`: Integer, FK `users.id` (SET NULL), nullable
   - `evaluated_at`: DateTime (UTC)
   - Constraint: `UNIQUE(session_id, question_id)`

10. **`proctor_events`**
    - `id`: Integer Primary Key
    - `session_id`: Integer, FK `exam_sessions.id` (CASCADE)
    - `event_type`: Enum (`tab_switch`, `multiple_faces`, `no_face`, `gaze_deviation`, `unauthorized_device`, `voice_detected`, `browser_resize`, `full_screen_exit`, `other`)
    - `suspicion_points`: Integer, default 1
    - `timestamp`: DateTime (UTC), indexed
    - `event_metadata`: JSON (telemetry, duration, confidence)

---

## 3. Project Structure

```
ai_exam_platform/
├── alembic/
│   ├── versions/
│   │   ├── 001_initial_schema.py             # Initial 9-table schema
│   │   └── 002_week2_schema.py               # session_questions & distribution extensions
│   ├── env.py                                # Alembic environment linked to Base
│   └── script.py.mako                        # Migration template
├── app/
│   ├── auth/
│   │   ├── dependencies.py                   # Role verification & auth dependencies
│   │   ├── jwt.py                            # JWT encoding/decoding & token expiration
│   │   └── security.py                       # Argon2 password hashing (pwdlib)
│   ├── database/
│   │   ├── config.py                         # Pydantic Settings & environment variables
│   │   └── session.py                        # PostgreSQL engine & session factory
│   ├── models/
│   │   ├── base.py                           # DeclarativeBase & UTC helpers
│   │   ├── enums.py                          # UserRole, QuestionType, ExamSessionStatus, etc.
│   │   ├── exam.py                           # Exam & ExamQuestion models
│   │   ├── question.py                       # QuestionBank & Option models
│   │   ├── session.py                        # ExamSession, SessionQuestion, Answer, Result, ProctorEvent
│   │   └── user.py                           # User model
│   ├── routes/
│   │   ├── auth.py                           # Register, Login, Me, and Provisioning endpoints
│   │   ├── dashboards.py                     # Student, Examiner, Admin protected dashboards
│   │   ├── questions.py                      # Question Bank CRUD endpoints
│   │   └── exams.py                          # Exam configuration & paper generation endpoints
│   ├── schemas/
│   │   ├── dashboard.py                      # Dashboard response schemas
│   │   ├── exam.py                           # Exam request/response schemas & distributions
│   │   ├── question.py                       # Question & Option request/response schemas
│   │   ├── session.py                        # Session, Answer, Result, ProctorEvent schemas
│   │   └── user.py                           # User & Token schemas
│   ├── services/
│   │   ├── user_service.py                   # Registration, Authentication, Provisioning
│   │   ├── question_service.py               # Question CRUD & availability queries
│   │   ├── exam_service.py                   # Exam creation, update & distribution verification
│   │   └── paper_generation_service.py       # Deterministic seed, question sampling & paper generation
│   └── main.py                               # FastAPI application entrypoint
├── tests/
│   ├── conftest.py                           # Pytest fixtures, isolated test engine, JWT tokens
│   ├── test_auth.py                          # Tests for Argon2, JWT, registration, login
│   ├── test_models.py                        # Tests for domain models, constraints, relationships
│   ├── test_roles.py                         # Tests for RBAC permissions across roles
│   ├── test_questions.py                     # Tests for Question Bank CRUD & 5 question types
│   ├── test_exams.py                         # Tests for Exam configuration & pool validations
│   └── test_paper_generation.py              # Tests for deterministic paper generation & security
├── .env.example                              # Template environment variables
├── .gitignore                                # Git ignored files
├── alembic.ini                               # Alembic configuration
├── pytest.ini                                # Pytest configuration
├── requirements.txt                          # Pinned production dependencies
└── README.md                                 # Documentation
```

---

## 4. API Endpoints Reference

### Authentication (`/auth`)
| Method | Endpoint | Allowed Roles | Description |
|---|---|---|---|
| `POST` | `/auth/register` | Public | Register new candidate (strictly defaults to `student`) |
| `POST` | `/auth/login` | Public | Authenticate user and issue signed JWT access token |
| `GET` | `/auth/me` | Authenticated | Retrieve authenticated user's profile |
| `POST` | `/auth/provision` | Admin / Secret | Provision privileged Examiner or Administrator accounts |

### Question Bank Management (`/questions`)
*Restricted to authorized Examiners and Administrators.*
| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/questions` | Create question with type, marks, difficulty, options, and model answer |
| `GET` | `/questions` | List questions with filtering (`subject`, `difficulty`, `question_type`, pagination) |
| `GET` | `/questions/{id}` | Retrieve full question details (including correct answers for examiners) |
| `PUT` | `/questions/{id}` | Update question text, marks, negative marks, difficulty, or options |
| `DELETE` | `/questions/{id}` | Delete question and cascade-delete its options (HTTP 204) |

#### Question Type Validation Rules:
- **`mcq` (Single-choice):** Must have >= 2 options and **exactly 1** correct option (`is_correct=True`).
- **`multi_select` (Multiple-choice):** Must have >= 2 options and **at least 1** correct option.
- **`image_upload`:** Requires positive maximum marks (`marks > 0`).
- **`short_answer` / `long_answer`:** Require positive maximum marks (`marks > 0`), supports model answers.

### Examination Configuration (`/exams`)
| Method | Endpoint | Allowed Roles | Description |
|---|---|---|---|
| `POST` | `/exams` | Examiner, Admin | Create examination with duration, windows, proctoring settings, distributions |
| `GET` | `/exams` | Authenticated | List examinations (Students only see published exams) |
| `GET` | `/exams/{id}` | Authenticated | Retrieve examination details |
| `PUT` | `/exams/{id}` | Examiner, Admin | Update examination configuration (Students rejected with HTTP 403) |
| `POST` | `/exams/{id}/questions` | Examiner, Admin | Configure question selection (difficulty/type distributions or direct question IDs) |
| `GET` | `/exams/{id}/paper` | Authenticated Candidate | Retrieve or generate candidate's deterministic question paper |
| `POST` | `/exams/{id}/paper` | Authenticated Candidate | Initialize and retrieve candidate's question paper |
| `GET` | `/exams/{id}/sessions/{session_id}/paper` | Authenticated Candidate | Retrieve paper for session (verifies candidate ownership, rejects cross-student access with HTTP 403) |
| `POST` | `/exams/{id}/start` | Authenticated Student | Start timed examination session, initialize timer, and issue exam-session JWT |
| `GET` | `/exams/{id}/session/status` | Authenticated Student | Real-time session timer status, server time, remaining seconds, submission state |
| `POST` | `/exams/{id}/answers` | Authenticated Student | Save or update MCQ, multi-select, short-answer, and long-answer responses |
| `GET` | `/exams/{id}/answers` | Authenticated Student | Retrieve all candidate's saved answers for the active session |
| `POST` | `/exams/{id}/answers/{question_id}/image` | Authenticated Student | Upload image response (validated MIME, 5MB limit, auto 200x200 thumbnail) |
| `POST` | `/exams/{id}/submit` | Authenticated Student | Finalize examination submission, trigger auto-evaluation, calculate objective scores |

#### Examination Validation & Security:
- Exam window validation: `start_time < end_time` and `(end_time - start_time) >= duration`.
- Sufficient question availability verification: Ensures that the question bank has enough questions matching the exam subject and requested difficulty/type distributions before creating or configuring exams.
- Answer leakage protection: Candidate-facing responses **never expose `is_correct` in options or `model_answer` in questions**.

---

## 5. Randomized Question Paper Generation

The question paper generation service implements deterministic candidate paper generation:
1. **Cryptographic Seed:** Derived deterministically from HMAC/SHA-256 combining the server-side secret (`JWT_SECRET_KEY`), `exam_id`, and `student_id`.
2. **Distribution Selection:** Selects questions matching configured difficulty (`easy`, `medium`, `hard`) and type distributions from the exam's subject pool.
3. **Idempotence & Persistence:** Once generated, questions are persisted with sequence ordering in `session_questions`. Subsequent reconnections or page refreshes return the exact same questions and sequence.
4. **Candidate Isolation:** Prevents candidates from inspecting another student's generated examination paper.

---

## 6. Running Tests

Run the complete automated test suite (61 passing tests):
```bash
pytest -v
```

### Test Suite Summary:
- **`tests/test_session_engine.py` (10 tests):**
  - Valid session start, timer establishment, and exam-session JWT issuance.
  - Unauthorized access checks (examiner/admin rejected with 403, anonymous with 401).
  - Unpublished exam rejection (HTTP 400).
  - Outside exam window rejection (before start or after end).
  - Repeated start idempotency (returns existing session without timer reset).
  - Concurrency protection against duplicate session creation.
  - Invalid, expired, and mismatched session token rejection (HTTP 401 & 403).
  - Server-side timer calculation ignoring client clock.
  - Independent expiry enforcement and auto-submission trigger.
  - APScheduler restart recovery for active/expired sessions during downtime.
- **`tests/test_answer_apis.py` (9 tests):**
  - MCQ answer submission and option validation (exactly 1 valid option).
  - Multi-select answer submission and validation (multiple valid option IDs).
  - Short-answer (<=100 words) and long-answer (<=500 words) word count validation.
  - Question-paper ownership validation (rejection of unassigned questions).
  - Answer persistence and retrieval across reconnections.
  - Image upload with safe server-generated filenames, secure paths, and 200x200 thumbnails.
  - Image format and size validation (MIME check, 5MB limit, corruption checks).
  - Candidate isolation preventing cross-student answer tampering (HTTP 403).
  - Rejection of answer submissions after expiry or final submission (HTTP 400).
- **`tests/test_evaluation_submission.py` (7 tests):**
  - MCQ evaluation (correct awards full marks, negative marking applied on incorrect).
  - Multi-select exact-set matching (+marks on exact match, negative marks on mismatch).
  - Unanswered question handling (0.0 marks, no negative penalty).
  - Overall objective score calculation and persistence in `session.total_score`.
  - Subjective answer preservation (short/long text and images preserved without premature grading).
  - Manual submission flow (`POST /exams/{id}/submit`).
  - Automatic submission flow via scheduler (`is_auto=True`).
  - Submission idempotency (duplicate calls return identical scores without duplicating `Result` rows).
- **`tests/test_questions.py` (5 tests):**
  - MCQ exactly-one-correct option validation (0, 1, 2 correct options).
  - Multi-select validation (0, 1, >=2 correct options).
  - Image-upload positive marks validation.
  - Full Question Bank CRUD and filtering.
  - Unauthorized question management rejection (HTTP 401 & 403).
- **`tests/test_exams.py` (5 tests):**
  - Exam creation, retrieval, and proctoring settings validation.
  - Invalid duration (<= 0) and time windows (inverted, window < duration).
  - Invalid difficulty distributions (sum mismatch, negative count, invalid key).
  - Insufficient question availability rejection (HTTP 400).
  - Student modification rejection (HTTP 403).
- **`tests/test_paper_generation.py` (5 tests):**
  - Deterministic paper generation for the same student on repeated requests.
  - Question persistence in `session_questions` without duplicate generation.
  - Different student paper generation when question pool permits.
  - Candidate isolation preventing cross-student access (HTTP 403).
  - Security verification that `is_correct` and `model_answer` are omitted from student responses.
- **`tests/test_auth.py` (12 tests) & `tests/test_roles.py` (4 tests) & `tests/test_models.py` (4 tests):**
  - Argon2 password hashing, JWT expiration, RBAC dashboards, and relational integrity.

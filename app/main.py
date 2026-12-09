from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.routes.auth import router as auth_router
from app.routes.dashboards import router as dashboards_router
from app.routes.questions import router as questions_router
from app.routes.exams import router as exams_router
from app.routes.proctoring import router as proctoring_router
from app.routes.grading import router as grading_router
from app.services.scheduler_service import start_scheduler, stop_scheduler, restore_scheduled_sessions


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: Start APScheduler and restore pending session timers
    start_scheduler()
    restore_scheduled_sessions()
    yield
    # Shutdown: Stop APScheduler gracefully
    stop_scheduler()


app = FastAPI(
    title="AI-Based Intelligent Examination Platform with Automated Proctoring",
    description="Intelligent Examination Platform Backend: Auth, RBAC, Question Bank, Exam Config, Timed Session Engine, Answer APIs, Auto-Evaluation",
    version="1.0.0",
    lifespan=lifespan,
)

# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include Routers
app.include_router(auth_router)
app.include_router(dashboards_router)
app.include_router(questions_router)
app.include_router(exams_router)
app.include_router(proctoring_router)
app.include_router(grading_router)


@app.get("/", tags=["Health"])
def root():
    return {
        "status": "online",
        "service": "AI-Based Intelligent Examination Platform",
        "version": "1.0.0"
    }


@app.get("/health", tags=["Health"])
def health():
    return {"status": "healthy"}


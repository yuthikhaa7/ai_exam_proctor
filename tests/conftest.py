import os
import email_validator
import pytest

email_validator.CHECK_DELIVERABILITY = False
from typing import Generator
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker, Session
from sqlalchemy.pool import StaticPool

from app.main import app
from app.database.config import settings
from app.database.session import get_db
from app.models.base import Base
from app.models.enums import UserRole
from app.models.user import User
from app.auth.security import get_password_hash
from app.auth.jwt import create_access_token


def get_test_engine():
    """
    Determine the test database engine.
    Prefers PostgreSQL when TEST_DATABASE_URL or live DATABASE_URL is available.
    Falls back to isolated in-memory engine only for local unit tests if PostgreSQL is unreachable.
    """
    test_db_url = settings.TEST_DATABASE_URL or os.environ.get("TEST_DATABASE_URL")
    if test_db_url:
        return create_engine(test_db_url, pool_pre_ping=True)
    
    # Check if configured DATABASE_URL is reachable
    try:
        pg_engine = create_engine(settings.get_database_url(), pool_pre_ping=True)
        with pg_engine.connect() as conn:
            pass
        return pg_engine
    except Exception:
        # Fallback to an isolated in-memory test database for test suite execution
        engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        # Enable foreign key support in SQLite
        @event.listens_for(engine, "connect")
        def set_sqlite_pragma(dbapi_connection, connection_record):
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()
        return engine


test_engine = get_test_engine()
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)

from app.services.scheduler_service import set_db_session_factory
set_db_session_factory(TestingSessionLocal)


@pytest.fixture(scope="session", autouse=True)
def setup_test_db():
    """Create all 9 tables before running test session, and clean up after."""
    Base.metadata.create_all(bind=test_engine)
    yield
    Base.metadata.drop_all(bind=test_engine)


@pytest.fixture(scope="function")
def db_session() -> Generator[Session, None, None]:
    """Provide a transactional database session for each test that rolls back changes."""
    connection = test_engine.connect()
    transaction = connection.begin()
    session = TestingSessionLocal(bind=connection)

    yield session

    session.close()
    if transaction.is_active:
        transaction.rollback()
    connection.close()


@pytest.fixture(scope="function")
def client(db_session: Session) -> Generator[TestClient, None, None]:
    """Provide a FastAPI TestClient with overridden database dependency."""
    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture
def student_user(db_session: Session) -> User:
    """Create and return a fixture student user."""
    user = User(
        name="Test Student",
        email="student@example.com",
        password_hash=get_password_hash("StudentPassword123!"),
        role=UserRole.STUDENT,
        is_active=True
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture
def examiner_user(db_session: Session) -> User:
    """Create and return a fixture examiner user."""
    user = User(
        name="Test Examiner",
        email="examiner@example.com",
        password_hash=get_password_hash("ExaminerPassword123!"),
        role=UserRole.EXAMINER,
        is_active=True
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture
def admin_user(db_session: Session) -> User:
    """Create and return a fixture administrator user."""
    user = User(
        name="Test Admin",
        email="admin@example.com",
        password_hash=get_password_hash("AdminPassword123!"),
        role=UserRole.ADMIN,
        is_active=True
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture
def inactive_user(db_session: Session) -> User:
    """Create and return an inactive student user."""
    user = User(
        name="Inactive Student",
        email="inactive@example.com",
        password_hash=get_password_hash("InactivePassword123!"),
        role=UserRole.STUDENT,
        is_active=False
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture
def student_token(student_user: User) -> str:
    """Create a valid JWT access token for the student fixture."""
    return create_access_token(
        data={"sub": student_user.email, "role": student_user.role.value, "user_id": student_user.id}
    )


@pytest.fixture
def examiner_token(examiner_user: User) -> str:
    """Create a valid JWT access token for the examiner fixture."""
    return create_access_token(
        data={"sub": examiner_user.email, "role": examiner_user.role.value, "user_id": examiner_user.id}
    )


@pytest.fixture
def admin_token(admin_user: User) -> str:
    """Create a valid JWT access token for the admin fixture."""
    return create_access_token(
        data={"sub": admin_user.email, "role": admin_user.role.value, "user_id": admin_user.id}
    )

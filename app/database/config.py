import os
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import Field, field_validator


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

    # Database settings
    POSTGRES_USER: str = Field(default="postgres", alias="POSTGRES_USER")
    POSTGRES_PASSWORD: str = Field(default="", alias="POSTGRES_PASSWORD")
    POSTGRES_HOST: str = Field(default="localhost", alias="POSTGRES_HOST")
    POSTGRES_PORT: int = Field(default=5432, alias="POSTGRES_PORT")
    POSTGRES_DB: str = Field(default="ai_exam_platform", alias="POSTGRES_DB")

    DATABASE_URL: str | None = None
    TEST_DATABASE_URL: str | None = None

    # JWT Settings
    JWT_SECRET_KEY: str = Field(
        default="09d25e094faa6ca2556c818166b7a9563b93f7099f6f0f4caa6cf63b88e8d3e7",
        alias="JWT_SECRET_KEY"
    )
    JWT_ALGORITHM: str = Field(default="HS256", alias="JWT_ALGORITHM")
    ACCESS_TOKEN_EXPIRE_MINUTES: int = Field(default=60, alias="ACCESS_TOKEN_EXPIRE_MINUTES")

    # Bootstrap secret for initial privileged role provisioning
    ADMIN_BOOTSTRAP_SECRET: str = Field(
        default="super-secret-admin-provision-key-change-in-production",
        alias="ADMIN_BOOTSTRAP_SECRET"
    )

    # App environment
    ENVIRONMENT: str = Field(default="development", alias="ENVIRONMENT")

    def get_database_url(self) -> str:
        if self.DATABASE_URL:
            # Handle potential postgres:// scheme vs postgresql://
            url = self.DATABASE_URL
            if url.startswith("postgres://"):
                url = url.replace("postgres://", "postgresql+psycopg2://", 1)
            elif url.startswith("postgresql://") and not url.startswith("postgresql+"):
                url = url.replace("postgresql://", "postgresql+psycopg2://", 1)
            return url
        
        # Build from components
        user = self.POSTGRES_USER
        password = self.POSTGRES_PASSWORD
        host = self.POSTGRES_HOST
        port = self.POSTGRES_PORT
        db = self.POSTGRES_DB

        if password:
            return f"postgresql+psycopg2://{user}:{password}@{host}:{port}/{db}"
        return f"postgresql+psycopg2://{user}@{host}:{port}/{db}"


settings = Settings()


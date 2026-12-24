from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    mongo_uri: str = ""
    mongo_database: str = "billsnap"
    jwt_secret_key: str = "local-development-secret-change-before-deploy"
    brevo_api_key: str = ""
    brevo_sender_email: str = ""
    brevo_sender_name: str = "BillSnap"
    frontend_url: str = "http://localhost:5173"
    cors_origins: str = "http://localhost:5173"
    access_token_minutes: int = 15
    session_days: int = 30
    otp_ttl_minutes: int = 10
    cookie_secure: bool = False
    cookie_samesite: str = "lax"

    @property
    def allowed_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()

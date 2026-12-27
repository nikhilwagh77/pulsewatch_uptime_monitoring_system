import re
from datetime import datetime

from pydantic import AnyHttpUrl, BaseModel, ConfigDict, Field, field_validator

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_TELEGRAM_CHAT_ID_RE = re.compile(r"^-?\d{5,20}$")


def _validate_required_email(value: str) -> str:
    cleaned = value.strip().lower()
    if not _EMAIL_RE.match(cleaned):
        raise ValueError("Enter a valid email address")
    return cleaned


def _validate_optional_email(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if not _EMAIL_RE.match(cleaned):
        raise ValueError("Enter a valid email address")
    return cleaned


def _validate_optional_telegram_chat_id(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if not _TELEGRAM_CHAT_ID_RE.match(cleaned):
        raise ValueError(
            "Telegram chat ID must be numeric (e.g. 123456789 or -1001234567890)"
        )
    return cleaned


# --- Auth Schemas ---


class AuthCredentials(BaseModel):
    email: str = Field(max_length=255)
    password: str = Field(min_length=8, max_length=128)

    _clean_email = field_validator("email")(_validate_required_email)


class LoginRequest(BaseModel):
    email: str = Field(max_length=255)
    password: str = Field(min_length=1, max_length=128)

    _clean_email = field_validator("email")(_validate_required_email)


class UserResponse(BaseModel):
    id: int
    email: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class AuthResponse(BaseModel):
    user: UserResponse
    token: str


# --- Target Schemas ---


class TargetCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    url: AnyHttpUrl
    check_interval_seconds: int = Field(default=300, ge=30, le=86400)
    alert_email: str | None = Field(default=None, max_length=255)
    telegram_chat_id: str | None = Field(default=None, max_length=64)

    _clean_email = field_validator("alert_email")(_validate_optional_email)
    _clean_telegram = field_validator("telegram_chat_id")(
        _validate_optional_telegram_chat_id
    )


class TargetUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    is_active: bool | None = None
    check_interval_seconds: int | None = Field(default=None, ge=30, le=86400)
    alert_email: str | None = Field(default=None, max_length=255)
    telegram_chat_id: str | None = Field(default=None, max_length=64)

    _clean_email = field_validator("alert_email")(_validate_optional_email)
    _clean_telegram = field_validator("telegram_chat_id")(
        _validate_optional_telegram_chat_id
    )


class TargetResponse(BaseModel):
    id: int
    owner_id: int | None = None
    name: str
    url: str
    is_active: bool
    check_interval_seconds: int
    alert_email: str | None = None
    telegram_chat_id: str | None = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class PublicTargetResponse(BaseModel):
    """Sanitized public view — never exposes alert emails, Telegram IDs, or owner info."""

    id: int
    name: str
    url: str
    is_active: bool
    check_interval_seconds: int
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class CheckResultResponse(BaseModel):
    id: int
    target_id: int
    status_code: int | None
    response_time_ms: int | None
    is_up: bool
    error: str | None
    checked_at: datetime

    model_config = ConfigDict(from_attributes=True)


class TargetStatsResponse(BaseModel):
    target_id: int
    name: str
    url: str
    is_active: bool
    total_checks: int
    up_checks: int
    uptime_percent: float | None
    avg_response_time_ms: float | None
    last_checked_at: datetime | None
    last_is_up: bool | None


class DashboardMonitorItem(BaseModel):
    target: TargetResponse
    stats: TargetStatsResponse
    recent_checks: list[CheckResultResponse]


class PublicStatusMonitorItem(BaseModel):
    target: PublicTargetResponse
    stats: TargetStatsResponse
    recent_checks: list[CheckResultResponse]


class DashboardSummary(BaseModel):
    total_monitors: int
    up_monitors: int
    down_monitors: int
    paused_monitors: int
    pending_monitors: int
    overall_uptime_percent: float | None
    avg_response_time_ms: float | None


class DashboardResponse(BaseModel):
    summary: DashboardSummary
    monitors: list[DashboardMonitorItem]
    check_interval_seconds: int
    down_check_interval_seconds: int
    generated_at: datetime


class PublicStatusResponse(BaseModel):
    summary: DashboardSummary
    monitors: list[PublicStatusMonitorItem]
    check_interval_seconds: int
    down_check_interval_seconds: int
    generated_at: datetime


class IncidentItem(BaseModel):
    check_id: int
    target_id: int
    target_name: str
    target_url: str
    status_code: int | None
    response_time_ms: int | None
    error: str | None
    checked_at: datetime


class NotificationStatusResponse(BaseModel):
    email_configured: bool
    telegram_configured: bool


class TestAlertResponse(BaseModel):
    target_id: int
    results: dict[str, str]

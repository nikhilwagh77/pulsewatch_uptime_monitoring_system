import asyncio
import os
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from urllib.parse import quote

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response, status
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import case, func, inspect, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import auth
import checker
import models
import notifier
import schemas
from database import Base, SessionLocal, engine, get_db

STATIC_DIR = Path(__file__).resolve().parent / "static"


def ensure_schema_columns(bind_engine) -> None:
    """Safely add new columns to existing tables created before schema updates."""
    inspector = inspect(bind_engine)
    if "targets" not in inspector.get_table_names():
        return
    columns = {col["name"] for col in inspector.get_columns("targets")}
    migrations = [
        (
            "check_interval_seconds",
            "ALTER TABLE targets ADD COLUMN check_interval_seconds INTEGER NOT NULL DEFAULT 300",
        ),
        (
            "alert_email",
            "ALTER TABLE targets ADD COLUMN alert_email VARCHAR(255)",
        ),
        (
            "telegram_chat_id",
            "ALTER TABLE targets ADD COLUMN telegram_chat_id VARCHAR(64)",
        ),
        (
            "owner_id",
            "ALTER TABLE targets ADD COLUMN owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL",
        ),
    ]
    with bind_engine.begin() as conn:
        for column_name, sql in migrations:
            if column_name not in columns:
                conn.execute(text(sql))


@asynccontextmanager
async def lifespan(app: FastAPI):
    Base.metadata.create_all(bind=engine)
    ensure_schema_columns(engine)

    stop_event = asyncio.Event()
    scheduler_task: asyncio.Task | None = None
    if os.getenv("ENABLE_SCHEDULER", "true").lower() == "true":
        scheduler_task = asyncio.create_task(checker.run_scheduler(stop_event))

    try:
        yield
    finally:
        stop_event.set()
        if scheduler_task is not None:
            await scheduler_task


app = FastAPI(title="PulseWatch — Uptime Monitor API", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=500)


@app.middleware("http")
async def add_cache_headers(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/static/") or path == "/favicon.ico":
        # Revalidate quickly in dev while still enabling instant 304/cache hits.
        response.headers.setdefault("Cache-Control", "public, max-age=3600")
    return response


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


def _get_owned_target(
    db: Session, target_id: int, current_user: models.User
) -> models.Target:
    target = db.get(models.Target, target_id)
    if target is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Target not found",
        )
    if target.owner_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to access this monitor",
        )
    return target


def _verify_and_get_target_url(target_id: int, owner_id: int) -> str:
    with SessionLocal() as db:
        target = db.get(models.Target, target_id)
        if target is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Target not found",
            )
        if target.owner_id != owner_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to check this monitor",
            )
        return target.url


def _verify_and_get_alert_context(target_id: int, owner_id: int) -> dict:
    with SessionLocal() as db:
        target = db.get(models.Target, target_id)
        if target is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Target not found",
            )
        if target.owner_id != owner_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to alert this monitor",
            )
        latest = db.scalar(
            select(models.CheckResult)
            .where(models.CheckResult.target_id == target_id)
            .order_by(models.CheckResult.checked_at.desc(), models.CheckResult.id.desc())
            .limit(1)
        )
        return {
            "id": target.id,
            "name": target.name,
            "url": target.url,
            "check_interval_seconds": target.check_interval_seconds,
            "alert_email": target.alert_email,
            "telegram_chat_id": target.telegram_chat_id,
            "latest_status_code": latest.status_code if latest else None,
            "latest_response_time_ms": latest.response_time_ms if latest else None,
            "latest_error": latest.error if latest else None,
            "latest_checked_at": latest.checked_at if latest else None,
        }


def _build_dashboard_payload(
    db: Session,
    checks_limit: int,
    owner_id: int | None,
    public: bool = False,
):
    target_stmt = select(models.Target).order_by(models.Target.id)
    if owner_id is not None:
        target_stmt = target_stmt.where(models.Target.owner_id == owner_id)
    targets = db.scalars(target_stmt).all()
    target_ids = [t.id for t in targets]

    stats_map: dict[int, object] = {}
    recent_map: dict[int, list[models.CheckResult]] = defaultdict(list)

    if target_ids:
        stats_rows = db.execute(
            select(
                models.CheckResult.target_id,
                func.count(models.CheckResult.id).label("total_checks"),
                func.coalesce(
                    func.sum(case((models.CheckResult.is_up.is_(True), 1), else_=0)),
                    0,
                ).label("up_checks"),
                func.avg(models.CheckResult.response_time_ms).label("avg_ms"),
            )
            .where(models.CheckResult.target_id.in_(target_ids))
            .group_by(models.CheckResult.target_id)
        ).all()
        stats_map = {row.target_id: row for row in stats_rows}

        ranked = (
            select(
                models.CheckResult.id.label("check_id"),
                func.row_number()
                .over(
                    partition_by=models.CheckResult.target_id,
                    order_by=(
                        models.CheckResult.checked_at.desc(),
                        models.CheckResult.id.desc(),
                    ),
                )
                .label("rn"),
            )
            .where(models.CheckResult.target_id.in_(target_ids))
            .subquery()
        )
        recent_rows = db.scalars(
            select(models.CheckResult)
            .join(ranked, models.CheckResult.id == ranked.c.check_id)
            .where(ranked.c.rn <= checks_limit)
            .order_by(
                models.CheckResult.target_id,
                models.CheckResult.checked_at.desc(),
                models.CheckResult.id.desc(),
            )
        ).all()
        for row in recent_rows:
            recent_map[row.target_id].append(row)

    monitors = []
    up_monitors = 0
    down_monitors = 0
    paused_monitors = 0
    pending_monitors = 0
    total_checks_all = 0
    up_checks_all = 0
    latency_values: list[float] = []

    for target in targets:
        srow = stats_map.get(target.id)
        recent = recent_map.get(target.id, [])
        latest = recent[0] if recent else None

        total_checks = int(srow.total_checks) if srow else 0
        up_checks = int(srow.up_checks) if srow else 0
        avg_ms = (
            round(float(srow.avg_ms), 2) if (srow and srow.avg_ms is not None) else None
        )
        uptime_pct = (
            round((up_checks / total_checks) * 100, 2) if total_checks > 0 else None
        )

        total_checks_all += total_checks
        up_checks_all += up_checks
        if avg_ms is not None:
            latency_values.append(avg_ms)

        if not target.is_active:
            paused_monitors += 1
        elif latest is None:
            pending_monitors += 1
        elif latest.is_up:
            up_monitors += 1
        else:
            down_monitors += 1

        stats_obj = schemas.TargetStatsResponse(
            target_id=target.id,
            name=target.name,
            url=target.url,
            is_active=target.is_active,
            total_checks=total_checks,
            up_checks=up_checks,
            uptime_percent=uptime_pct,
            avg_response_time_ms=avg_ms,
            last_checked_at=latest.checked_at if latest else None,
            last_is_up=latest.is_up if latest else None,
        )

        if public:
            # Strip detailed internal error messages and all private target fields.
            public_checks = [
                schemas.CheckResultResponse(
                    id=c.id,
                    target_id=c.target_id,
                    status_code=c.status_code,
                    response_time_ms=c.response_time_ms,
                    is_up=c.is_up,
                    error=None,
                    checked_at=c.checked_at,
                )
                for c in recent
            ]
            monitors.append(
                schemas.PublicStatusMonitorItem(
                    target=schemas.PublicTargetResponse.model_validate(target),
                    stats=stats_obj,
                    recent_checks=public_checks,
                )
            )
        else:
            monitors.append(
                schemas.DashboardMonitorItem(
                    target=schemas.TargetResponse.model_validate(target),
                    stats=stats_obj,
                    recent_checks=[
                        schemas.CheckResultResponse.model_validate(c) for c in recent
                    ],
                )
            )

    summary = schemas.DashboardSummary(
        total_monitors=len(targets),
        up_monitors=up_monitors,
        down_monitors=down_monitors,
        paused_monitors=paused_monitors,
        pending_monitors=pending_monitors,
        overall_uptime_percent=(
            round((up_checks_all / total_checks_all) * 100, 2)
            if total_checks_all > 0
            else None
        ),
        avg_response_time_ms=(
            round(sum(latency_values) / len(latency_values), 2)
            if latency_values
            else None
        ),
    )

    cls = schemas.PublicStatusResponse if public else schemas.DashboardResponse
    return cls(
        summary=summary,
        monitors=monitors,
        check_interval_seconds=checker.CHECK_INTERVAL_SECONDS,
        down_check_interval_seconds=checker.DOWN_CHECK_INTERVAL_SECONDS,
        generated_at=datetime.now(timezone.utc),
    )


# --- Web UI Routes ---


@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    return FileResponse(STATIC_DIR / "favicon.ico", media_type="image/x-icon")


@app.get("/", include_in_schema=False)
def serve_landing(request: Request):
    # Inject initial nav state server-side when session cookie is valid? No—keep FileResponse
    # fast; HTML inline hint + cached /api/auth/me handles instant nav with zero flicker.
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/app", include_in_schema=False)
def serve_dashboard():
    return FileResponse(STATIC_DIR / "app.html")


@app.get("/login", include_in_schema=False)
def serve_login_page():
    return FileResponse(STATIC_DIR / "app.html")


@app.get("/signup", include_in_schema=False)
def serve_signup_page():
    return FileResponse(STATIC_DIR / "app.html")


@app.get("/status", include_in_schema=False)
def serve_status_page():
    return FileResponse(STATIC_DIR / "status.html")


# --- Health Endpoints ---


@app.get("/health", tags=["Health"])
def health():
    return {"status": "ok"}


@app.get("/health/db", tags=["Health"])
def dbhealth(db: Session = Depends(get_db)):
    db.execute(text("SELECT 1"))
    return {"database": "ok"}


# --- Authentication Endpoints ---


@app.post(
    "/api/auth/register",
    response_model=schemas.AuthResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Auth"],
)
def register(
    payload: schemas.AuthCredentials,
    response: Response,
    db: Session = Depends(get_db),
):
    email = auth.normalize_email(payload.email)
    user = models.User(email=email, password_hash=auth.hash_password(payload.password))
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists",
        )
    db.refresh(user)
    token, expires_at = auth.create_session(db, user.id)
    auth.set_session_cookie(response, token, expires_at)
    return schemas.AuthResponse(
        user=schemas.UserResponse.model_validate(user),
        token=token,
    )


@app.post("/api/auth/login", response_model=schemas.AuthResponse, tags=["Auth"])
def login(
    payload: schemas.LoginRequest,
    response: Response,
    db: Session = Depends(get_db),
):
    email = auth.normalize_email(payload.email)
    user = db.scalar(select(models.User).where(models.User.email == email))
    if user is None or not auth.verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    token, expires_at = auth.create_session(db, user.id)
    auth.set_session_cookie(response, token, expires_at)
    return schemas.AuthResponse(
        user=schemas.UserResponse.model_validate(user),
        token=token,
    )


@app.post("/api/auth/logout", status_code=status.HTTP_204_NO_CONTENT, tags=["Auth"])
def logout(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    auth.delete_session(db, auth.extract_token(request))
    auth.clear_session_cookie(response)
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


@app.get("/api/auth/me", response_model=schemas.UserResponse, tags=["Auth"])
def get_me(current_user: models.User = Depends(auth.get_current_user)):
    return current_user


@app.get("/api/auth/providers", tags=["Auth"])
def get_auth_providers():
    return {"google_enabled": auth.is_google_auth_configured()}


@app.get("/api/auth/google/login", include_in_schema=False)
def google_oauth_login(request: Request):
    config = auth.get_google_oauth_config()
    if config is None:
        msg = quote("Google Sign-In is not configured on this server yet.")
        return RedirectResponse(url=f"/login?auth_error={msg}", status_code=302)

    state = auth.secrets.token_urlsafe(32)
    redirect_uri = auth.resolve_google_redirect_uri(request, config)
    google_url = auth.build_google_authorization_url(
        client_id=config["client_id"],
        redirect_uri=redirect_uri,
        state=state,
    )
    redirect = RedirectResponse(url=google_url, status_code=302)
    auth.set_oauth_state_cookie(redirect, state)
    return redirect


@app.get("/api/auth/google/callback", name="google_oauth_callback", include_in_schema=False)
async def google_oauth_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    db: Session = Depends(get_db),
):
    if error:
        msg = quote(f"Google sign-in cancelled or failed ({error}).")
        resp = RedirectResponse(url=f"/login?auth_error={msg}", status_code=302)
        auth.clear_oauth_state_cookie(resp)
        return resp

    config = auth.get_google_oauth_config()
    expected_state = request.cookies.get(auth.OAUTH_STATE_COOKIE_NAME)
    if (
        config is None
        or not code
        or not state
        or not expected_state
        or not auth.hmac.compare_digest(state, expected_state)
    ):
        msg = quote("Invalid or expired Google sign-in session. Please try again.")
        resp = RedirectResponse(url=f"/login?auth_error={msg}", status_code=302)
        auth.clear_oauth_state_cookie(resp)
        return resp

    try:
        redirect_uri = auth.resolve_google_redirect_uri(request, config)
        email = await auth.exchange_google_code_for_email(code, redirect_uri, config)
    except Exception:
        msg = quote("Could not verify your Google account. Please try again.")
        resp = RedirectResponse(url=f"/login?auth_error={msg}", status_code=302)
        auth.clear_oauth_state_cookie(resp)
        return resp

    user = auth.get_or_create_oauth_user(db, email)
    token, expires_at = auth.create_session(db, user.id)
    resp = RedirectResponse(url="/app", status_code=302)
    auth.set_session_cookie(resp, token, expires_at)
    auth.clear_oauth_state_cookie(resp)
    return resp


# --- Public Status Endpoint (Sanitized, Read-Only) ---


@app.get("/api/status", response_model=schemas.PublicStatusResponse, tags=["Public"])
def get_public_status(
    checks_limit: int = Query(default=30, ge=1, le=100),
    db: Session = Depends(get_db),
):
    return _build_dashboard_payload(
        db, checks_limit=checks_limit, owner_id=None, public=True
    )


# --- Authenticated Dashboard & Incidents Endpoints ---


@app.get("/api/dashboard", response_model=schemas.DashboardResponse, tags=["Dashboard"])
def get_dashboard(
    checks_limit: int = Query(default=24, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    return _build_dashboard_payload(
        db, checks_limit=checks_limit, owner_id=current_user.id, public=False
    )


@app.get("/api/incidents", response_model=list[schemas.IncidentItem], tags=["Dashboard"])
def list_incidents(
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    rows = db.execute(
        select(
            models.CheckResult.id.label("check_id"),
            models.CheckResult.target_id,
            models.Target.name.label("target_name"),
            models.Target.url.label("target_url"),
            models.CheckResult.status_code,
            models.CheckResult.response_time_ms,
            models.CheckResult.error,
            models.CheckResult.checked_at,
        )
        .join(models.Target, models.Target.id == models.CheckResult.target_id)
        .where(
            models.Target.owner_id == current_user.id,
            models.CheckResult.is_up.is_(False),
        )
        .order_by(models.CheckResult.checked_at.desc(), models.CheckResult.id.desc())
        .limit(limit)
    ).all()

    return [
        schemas.IncidentItem(
            check_id=r.check_id,
            target_id=r.target_id,
            target_name=r.target_name,
            target_url=r.target_url,
            status_code=r.status_code,
            response_time_ms=r.response_time_ms,
            error=r.error,
            checked_at=r.checked_at,
        )
        for r in rows
    ]


@app.get(
    "/api/notifications/status",
    response_model=schemas.NotificationStatusResponse,
    tags=["Notifications"],
)
def get_notifications_status():
    return notifier.get_notification_capabilities()


# --- Targets CRUD & Checks (Strictly Owner-Scoped) ---


@app.post(
    "/targets",
    response_model=schemas.TargetResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Targets"],
)
def create_target(
    payload: schemas.TargetCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    target = models.Target(
        owner_id=current_user.id,
        name=payload.name,
        url=str(payload.url),
        check_interval_seconds=payload.check_interval_seconds,
        alert_email=payload.alert_email,
        telegram_chat_id=payload.telegram_chat_id,
    )
    db.add(target)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Target URL is already being monitored",
        )
    db.refresh(target)
    return target


@app.get("/targets", response_model=list[schemas.TargetResponse], tags=["Targets"])
def list_targets(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    return db.scalars(
        select(models.Target)
        .where(models.Target.owner_id == current_user.id)
        .order_by(models.Target.id)
    ).all()


@app.get(
    "/targets/{target_id}", response_model=schemas.TargetResponse, tags=["Targets"]
)
def get_target(
    target_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    return _get_owned_target(db, target_id, current_user)


@app.patch(
    "/targets/{target_id}", response_model=schemas.TargetResponse, tags=["Targets"]
)
def update_target(
    target_id: int,
    payload: schemas.TargetUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    target = _get_owned_target(db, target_id, current_user)
    updates = payload.model_dump(exclude_unset=True)
    for field, value in updates.items():
        if value is None and field in {"name", "is_active", "check_interval_seconds"}:
            continue
        setattr(target, field, value)
    db.commit()
    db.refresh(target)
    return target


@app.delete(
    "/targets/{target_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    tags=["Targets"],
)
def delete_target(
    target_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    target = _get_owned_target(db, target_id, current_user)
    db.delete(target)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.post(
    "/targets/{target_id}/check",
    response_model=schemas.CheckResultResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Checks"],
)
async def run_manual_check(
    target_id: int,
    current_user: models.User = Depends(auth.get_current_user),
):
    target_url = await asyncio.to_thread(
        _verify_and_get_target_url, target_id, current_user.id
    )
    return await checker.check_single_target(target_id, target_url)


@app.post(
    "/targets/{target_id}/test-alert",
    response_model=schemas.TestAlertResponse,
    tags=["Notifications"],
)
async def send_test_alert(
    target_id: int,
    current_user: models.User = Depends(auth.get_current_user),
):
    ctx = await asyncio.to_thread(
        _verify_and_get_alert_context, target_id, current_user.id
    )
    if not ctx["alert_email"] and not ctx["telegram_chat_id"]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Add an alert email or Telegram chat ID to this monitor first",
        )
    results = await notifier.send_target_alert(
        event="test",
        target_id=ctx["id"],
        target_name=ctx["name"],
        target_url=ctx["url"],
        alert_email=ctx["alert_email"],
        telegram_chat_id=ctx["telegram_chat_id"],
        status_code=ctx["latest_status_code"],
        response_time_ms=ctx["latest_response_time_ms"],
        error=ctx["latest_error"],
        checked_at=ctx["latest_checked_at"],
        check_interval_seconds=ctx["check_interval_seconds"],
        down_retry_seconds=checker.DOWN_CHECK_INTERVAL_SECONDS,
    )
    return schemas.TestAlertResponse(target_id=target_id, results=results)


@app.get(
    "/targets/{target_id}/checks",
    response_model=list[schemas.CheckResultResponse],
    tags=["Checks"],
)
def list_target_checks(
    target_id: int,
    limit: int = Query(default=50, ge=1, le=500),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    _get_owned_target(db, target_id, current_user)
    return db.scalars(
        select(models.CheckResult)
        .where(models.CheckResult.target_id == target_id)
        .order_by(models.CheckResult.checked_at.desc(), models.CheckResult.id.desc())
        .limit(limit)
    ).all()


@app.get(
    "/targets/{target_id}/stats",
    response_model=schemas.TargetStatsResponse,
    tags=["Checks"],
)
def get_target_stats(
    target_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(auth.get_current_user),
):
    target = _get_owned_target(db, target_id, current_user)

    total_checks, up_checks, avg_response_time = db.execute(
        select(
            func.count(models.CheckResult.id),
            func.coalesce(
                func.sum(case((models.CheckResult.is_up.is_(True), 1), else_=0)),
                0,
            ),
            func.avg(models.CheckResult.response_time_ms),
        ).where(models.CheckResult.target_id == target_id)
    ).one()

    latest = db.scalar(
        select(models.CheckResult)
        .where(models.CheckResult.target_id == target_id)
        .order_by(models.CheckResult.checked_at.desc(), models.CheckResult.id.desc())
        .limit(1)
    )

    uptime_percent = (
        round((up_checks / total_checks) * 100, 2) if total_checks > 0 else None
    )
    avg_ms = round(float(avg_response_time), 2) if avg_response_time is not None else None

    return schemas.TargetStatsResponse(
        target_id=target.id,
        name=target.name,
        url=target.url,
        is_active=target.is_active,
        total_checks=total_checks,
        up_checks=up_checks,
        uptime_percent=uptime_percent,
        avg_response_time_ms=avg_ms,
        last_checked_at=latest.checked_at if latest else None,
        last_is_up=latest.is_up if latest else None,
    )

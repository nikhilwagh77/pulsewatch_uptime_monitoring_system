import asyncio
import logging
import os
import time
from datetime import datetime, timezone

import httpx
from sqlalchemy import func, select

import models
import notifier
from database import SessionLocal

logger = logging.getLogger(__name__)

# Default interval when a monitor is UP (5 minutes) so healthy sites aren't polled every 60s.
CHECK_INTERVAL_SECONDS = int(os.getenv("CHECK_INTERVAL_SECONDS", "300"))
# Faster retry interval while a monitor is DOWN so recovery is detected promptly.
DOWN_CHECK_INTERVAL_SECONDS = int(os.getenv("DOWN_CHECK_INTERVAL_SECONDS", "60"))
# How often the scheduler wakes up to find which active monitors are due.
SCHEDULER_TICK_SECONDS = int(os.getenv("SCHEDULER_TICK_SECONDS", "30"))
REQUEST_TIMEOUT_SECONDS = float(os.getenv("REQUEST_TIMEOUT_SECONDS", "10"))
MAX_ERROR_LENGTH = 500


def is_target_due(
    last_checked_at: datetime | None,
    last_is_up: bool | None,
    check_interval_seconds: int,
    now: datetime | None = None,
) -> bool:
    """Return True if a monitor should be checked now based on its state and schedule."""
    if last_checked_at is None:
        return True

    current = now or datetime.now(timezone.utc)
    if last_checked_at.tzinfo is None:
        last_checked_at = last_checked_at.replace(tzinfo=timezone.utc)

    # Healthy targets use their configured scheduled interval; down targets retry sooner.
    if last_is_up is True:
        effective_interval = check_interval_seconds
    else:
        effective_interval = min(check_interval_seconds, DOWN_CHECK_INTERVAL_SECONDS)

    return (current - last_checked_at).total_seconds() >= effective_interval


def determine_alert_event(prev_is_up: bool | None, new_is_up: bool) -> str | None:
    """Trigger alerts only on meaningful state transitions to avoid notification spam."""
    if new_is_up is False and prev_is_up is not False:
        return "down"
    if new_is_up is True and prev_is_up is False:
        return "recovered"
    return None


async def ping_url(client: httpx.AsyncClient, url: str) -> dict:
    """Send an async GET request and return check result fields."""
    start = time.perf_counter()
    try:
        response = await client.get(url, follow_redirects=True)
        elapsed_ms = int((time.perf_counter() - start) * 1000)
        is_up = 200 <= response.status_code < 400
        return {
            "status_code": response.status_code,
            "response_time_ms": elapsed_ms,
            "is_up": is_up,
            "error": None if is_up else f"Unexpected HTTP status: {response.status_code}",
        }
    except httpx.TimeoutException:
        elapsed_ms = int((time.perf_counter() - start) * 1000)
        return {
            "status_code": None,
            "response_time_ms": elapsed_ms,
            "is_up": False,
            "error": f"Request timed out after {REQUEST_TIMEOUT_SECONDS}s",
        }
    except httpx.RequestError as exc:
        elapsed_ms = int((time.perf_counter() - start) * 1000)
        return {
            "status_code": None,
            "response_time_ms": elapsed_ms,
            "is_up": False,
            "error": str(exc)[:MAX_ERROR_LENGTH],
        }


def get_target_url(target_id: int) -> str | None:
    with SessionLocal() as db:
        return db.scalar(
            select(models.Target.url).where(models.Target.id == target_id)
        )


def get_target_alert_context(target_id: int) -> dict | None:
    """Fetch a target's metadata, alert destinations, and latest check status."""
    with SessionLocal() as db:
        target = db.get(models.Target, target_id)
        if target is None:
            return None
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
            "prev_is_up": latest.is_up if latest else None,
            "latest_status_code": latest.status_code if latest else None,
            "latest_response_time_ms": latest.response_time_ms if latest else None,
            "latest_error": latest.error if latest else None,
            "latest_checked_at": latest.checked_at if latest else None,
        }


def _calculate_downtime_seconds(target_id: int, recovery_time: datetime) -> float | None:
    """Compute how long a target was continuously down before recovering."""
    with SessionLocal() as db:
        last_up_before = db.scalar(
            select(models.CheckResult.checked_at)
            .where(
                models.CheckResult.target_id == target_id,
                models.CheckResult.is_up.is_(True),
                models.CheckResult.checked_at < recovery_time,
            )
            .order_by(models.CheckResult.checked_at.desc(), models.CheckResult.id.desc())
            .limit(1)
        )
        first_down_stmt = select(models.CheckResult.checked_at).where(
            models.CheckResult.target_id == target_id,
            models.CheckResult.is_up.is_(False),
        )
        if last_up_before is not None:
            first_down_stmt = first_down_stmt.where(
                models.CheckResult.checked_at > last_up_before
            )
        outage_start = db.scalar(
            first_down_stmt.order_by(
                models.CheckResult.checked_at.asc(), models.CheckResult.id.asc()
            ).limit(1)
        )
    if outage_start is None:
        return None
    if outage_start.tzinfo is None:
        outage_start = outage_start.replace(tzinfo=timezone.utc)
    if recovery_time.tzinfo is None:
        recovery_time = recovery_time.replace(tzinfo=timezone.utc)
    return max(0.0, (recovery_time - outage_start).total_seconds())


def _get_due_active_targets(now: datetime | None = None) -> list[dict]:
    """Fetch active targets whose next scheduled check is due right now."""
    current = now or datetime.now(timezone.utc)
    with SessionLocal() as db:
        latest_ranked = (
            select(
                models.CheckResult.target_id,
                models.CheckResult.checked_at,
                models.CheckResult.is_up,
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
            .subquery()
        )
        rows = db.execute(
            select(
                models.Target.id,
                models.Target.name,
                models.Target.url,
                models.Target.check_interval_seconds,
                models.Target.alert_email,
                models.Target.telegram_chat_id,
                latest_ranked.c.checked_at,
                latest_ranked.c.is_up,
            )
            .outerjoin(
                latest_ranked,
                (latest_ranked.c.target_id == models.Target.id)
                & (latest_ranked.c.rn == 1),
            )
            .where(models.Target.is_active.is_(True))
        ).all()

    return [
        {
            "id": row.id,
            "name": row.name,
            "url": row.url,
            "check_interval_seconds": row.check_interval_seconds,
            "alert_email": row.alert_email,
            "telegram_chat_id": row.telegram_chat_id,
            "prev_is_up": row.is_up,
        }
        for row in rows
        if is_target_due(row.checked_at, row.is_up, row.check_interval_seconds, current)
    ]


def _save_check_results(results: list[tuple[int, dict]]) -> list[models.CheckResult]:
    with SessionLocal() as db:
        records = [
            models.CheckResult(target_id=target_id, **data)
            for target_id, data in results
        ]
        db.add_all(records)
        db.commit()
        for record in records:
            db.refresh(record)
        return records


async def _dispatch_transition_alerts(
    targets: list[dict],
    saved_records: list[models.CheckResult],
) -> None:
    tasks = []
    for target, record in zip(targets, saved_records):
        if not target["alert_email"] and not target["telegram_chat_id"]:
            continue
        event = determine_alert_event(target["prev_is_up"], record.is_up)
        if event is None:
            continue
        downtime_seconds = None
        if event == "recovered" and record.checked_at is not None:
            downtime_seconds = await asyncio.to_thread(
                _calculate_downtime_seconds, target["id"], record.checked_at
            )
        tasks.append(
            notifier.send_target_alert(
                event=event,
                target_id=target["id"],
                target_name=target["name"],
                target_url=target["url"],
                alert_email=target["alert_email"],
                telegram_chat_id=target["telegram_chat_id"],
                status_code=record.status_code,
                response_time_ms=record.response_time_ms,
                error=record.error,
                checked_at=record.checked_at,
                downtime_seconds=downtime_seconds,
                check_interval_seconds=target.get("check_interval_seconds"),
                down_retry_seconds=DOWN_CHECK_INTERVAL_SECONDS,
            )
        )
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


async def check_single_target(target_id: int, url: str) -> models.CheckResult:
    """Ping a single target URL, persist the result, and alert on state transition."""
    ctx = await asyncio.to_thread(get_target_alert_context, target_id)
    async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
        data = await ping_url(client, url)
    saved = await asyncio.to_thread(_save_check_results, [(target_id, data)])
    record = saved[0]
    if ctx is not None:
        await _dispatch_transition_alerts([ctx], [record])
    return record


async def check_all_active_targets(now: datetime | None = None) -> int:
    """Ping all active due targets concurrently, save results, and alert on transitions."""
    targets = await asyncio.to_thread(_get_due_active_targets, now)
    if not targets:
        return 0

    async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
        outcomes = await asyncio.gather(
            *(ping_url(client, t["url"]) for t in targets),
            return_exceptions=True,
        )

    results_to_save: list[tuple[int, dict]] = []
    for target, outcome in zip(targets, outcomes):
        if isinstance(outcome, Exception):
            logger.exception(
                "Unexpected error checking target %s (%s)",
                target["id"],
                target["url"],
                exc_info=outcome,
            )
            results_to_save.append(
                (
                    target["id"],
                    {
                        "status_code": None,
                        "response_time_ms": None,
                        "is_up": False,
                        "error": str(outcome)[:MAX_ERROR_LENGTH],
                    },
                )
            )
        else:
            results_to_save.append((target["id"], outcome))

    saved_records = await asyncio.to_thread(_save_check_results, results_to_save)
    await _dispatch_transition_alerts(targets, saved_records)
    return len(results_to_save)


async def run_scheduler(stop_event: asyncio.Event) -> None:
    """Wake on a short tick and check only active targets that are due."""
    logger.info(
        "Adaptive scheduler started (tick=%ss, default_up=%ss, down_retry=%ss)",
        SCHEDULER_TICK_SECONDS,
        CHECK_INTERVAL_SECONDS,
        DOWN_CHECK_INTERVAL_SECONDS,
    )
    while not stop_event.is_set():
        try:
            checked_count = await check_all_active_targets()
            if checked_count:
                logger.info("Scheduled check complete: %d due target(s)", checked_count)
        except Exception:
            logger.exception("Scheduled check cycle failed")

        try:
            await asyncio.wait_for(stop_event.wait(), timeout=SCHEDULER_TICK_SECONDS)
        except TimeoutError:
            pass

    logger.info("Uptime scheduler stopped")

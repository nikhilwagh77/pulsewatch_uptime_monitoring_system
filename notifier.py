import asyncio
import html
import logging
import os
import smtplib
from datetime import datetime, timezone
from email.message import EmailMessage

import httpx

logger = logging.getLogger(__name__)


def get_smtp_config() -> dict | None:
    """Return SMTP settings if email alerting is configured via environment variables."""
    host = os.getenv("SMTP_HOST", "").strip()
    user = os.getenv("SMTP_USER", "").strip()
    password = os.getenv("SMTP_PASSWORD", "")
    from_addr = os.getenv("SMTP_FROM", "").strip() or user
    port_raw = os.getenv("SMTP_PORT", "587").strip()
    use_ssl = os.getenv("SMTP_USE_SSL", "false").strip().lower() == "true"

    if not host or not from_addr:
        return None
    try:
        port = int(port_raw)
    except ValueError:
        logger.warning("Invalid SMTP_PORT value %r; defaulting to 587", port_raw)
        port = 587

    return {
        "host": host,
        "port": port,
        "user": user,
        "password": password,
        "from_addr": from_addr,
        "use_ssl": use_ssl,
    }


def get_telegram_token() -> str | None:
    """Return Telegram bot token if configured via TELEGRAM_BOT_TOKEN."""
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    return token or None


def get_app_base_url() -> str | None:
    base = os.getenv("APP_BASE_URL", "").strip().rstrip("/")
    return base or None


def get_notification_capabilities() -> dict[str, bool]:
    """Report which free notification channels are currently configured on this server."""
    return {
        "email_configured": get_smtp_config() is not None,
        "telegram_configured": get_telegram_token() is not None,
    }


def format_duration(seconds: int | float | None) -> str:
    if seconds is None:
        return ""
    total = max(0, int(round(seconds)))
    if total < 60:
        return f"{total}s"
    days, rem = divmod(total, 86400)
    hours, rem = divmod(rem, 3600)
    minutes, secs = divmod(rem, 60)
    parts: list[str] = []
    if days:
        parts.append(f"{days}d")
    if hours:
        parts.append(f"{hours}h")
    if minutes:
        parts.append(f"{minutes}m")
    if secs and not days and not hours:
        parts.append(f"{secs}s")
    return " ".join(parts) or "0s"


def format_interval(seconds: int | None) -> str:
    if not seconds:
        return "5m"
    if seconds < 60:
        return f"{seconds}s"
    if seconds < 3600:
        return f"{round(seconds / 60)}m"
    return f"{round(seconds / 3600)}h"


def explain_status(status_code: int | None, error: str | None) -> str:
    """Translate HTTP codes and low-level network errors into plain English."""
    err_lower = (error or "").lower()

    if status_code is not None:
        explanations = {
            400: "The server rejected the request (400 Bad Request). Check the URL path.",
            401: "The page requires login or authentication (401 Unauthorized).",
            403: "Access was blocked by the server or firewall (403 Forbidden).",
            404: "The monitored page was not found (404). It may have moved or been deleted.",
            408: "The server timed out waiting for the request (408).",
            429: "Too many requests were sent to this site (429 Rate Limited).",
            500: "Internal server error (500). Your app likely hit a crash or bug.",
            502: "Bad gateway (502). Your web server or proxy could not reach the app behind it.",
            503: "Service unavailable (503). The site may be down for maintenance or overloaded.",
            504: "Gateway timeout (504). The upstream server took too long to answer.",
        }
        if status_code in explanations:
            return explanations[status_code]
        if 200 <= status_code < 400:
            return "The website responded normally and looks healthy."
        if 400 <= status_code < 500:
            return f"The server returned a client error (HTTP {status_code})."
        if 500 <= status_code < 600:
            return f"The server returned an internal error (HTTP {status_code})."
        return f"Unexpected HTTP response ({status_code})."

    if "timed out" in err_lower or "timeout" in err_lower:
        return "The website did not respond in time. It may be overloaded or offline."
    if "getaddrinfo" in err_lower or "name or service" in err_lower or "dns" in err_lower:
        return "Could not resolve the domain name (DNS issue or invalid domain)."
    if "ssl" in err_lower or "certificate" in err_lower or "tls" in err_lower:
        return "SSL/TLS certificate check failed. The certificate may be expired or invalid."
    if "refused" in err_lower:
        return "Connection refused. The server may be stopped or blocking incoming traffic."
    if "connect" in err_lower:
        return "Could not establish a connection to the server."
    return error or "The website could not be reached."


def _format_timestamp(checked_at: datetime | None) -> str:
    ts = checked_at or datetime.now(timezone.utc)
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    else:
        ts = ts.astimezone(timezone.utc)
    return ts.strftime("%b %d, %Y • %H:%M UTC")


def _build_alert_model(
    *,
    event: str,
    target_id: int | None,
    target_name: str,
    target_url: str,
    status_code: int | None,
    response_time_ms: int | None,
    error: str | None,
    checked_at: datetime | None,
    downtime_seconds: float | None,
    check_interval_seconds: int | None,
    down_retry_seconds: int,
) -> dict:
    ts_str = _format_timestamp(checked_at)
    status_label = f"HTTP {status_code}" if status_code is not None else "No response"
    latency_label = f"{response_time_ms} ms" if response_time_ms is not None else "n/a"
    downtime_label = format_duration(downtime_seconds) if downtime_seconds is not None else ""
    explanation = explain_status(status_code, error)

    base_url = get_app_base_url()
    dashboard_url = (
        f"{base_url}/app?monitor={target_id}" if (base_url and target_id is not None) else None
    )

    if event == "down":
        emoji = "🔴"
        badge = "OUTAGE DETECTED"
        headline = f"{target_name} is offline"
        subject = f"🔴 Down: {target_name} ({status_label})"
        accent = "#dc2626"
        tint = "#fef2f2"
        border = "#fecaca"
        note = f"PulseWatch will keep checking every {format_interval(down_retry_seconds)} and alert you as soon as it recovers."
    elif event == "recovered":
        emoji = "🟢"
        badge = "RECOVERED"
        headline = f"{target_name} is back online"
        duration_suffix = f" after {downtime_label}" if downtime_label else ""
        subject = f"🟢 Recovered: {target_name} is back up{duration_suffix}"
        accent = "#16a34a"
        tint = "#f0fdf4"
        border = "#bbf7d0"
        normal_every = format_interval(check_interval_seconds)
        note = f"Monitoring has returned to its normal schedule (every {normal_every})."
    else:
        emoji = "✅"
        badge = "TEST ALERT"
        headline = f"Alerts are working for {target_name}"
        subject = f"✅ Test Alert: PulseWatch notifications work for {target_name}"
        accent = "#16a34a"
        tint = "#f0fdf4"
        border = "#bbf7d0"
        note = "You're all set! Real alerts are sent only when a monitor goes down or recovers—never spam."
        if status_code is None and not error:
            explanation = "No check has run yet, so this is a sample confirmation message."

    rows: list[tuple[str, str]] = [
        ("Website", target_url),
        ("HTTP Status", status_label),
        ("Response Time", latency_label),
    ]
    if event == "recovered" and downtime_label:
        rows.append(("Downtime", downtime_label))
    rows.append(("Checked At", ts_str))

    return {
        "emoji": emoji,
        "badge": badge,
        "headline": headline,
        "subject": subject,
        "accent": accent,
        "tint": tint,
        "border": border,
        "explanation": explanation,
        "technical_error": error if (event == "down" and error) else None,
        "note": note,
        "rows": rows,
        "target_name": target_name,
        "target_url": target_url,
        "status_label": status_label,
        "latency_label": latency_label,
        "downtime_label": downtime_label,
        "ts_str": ts_str,
        "dashboard_url": dashboard_url,
    }


def _render_plain_text(m: dict) -> str:
    lines = [
        f"{m['badge']} — {m['headline']}",
        "",
        m["explanation"],
        "",
    ]
    for label, value in m["rows"]:
        lines.append(f"{label}: {value}")
    if m["technical_error"]:
        lines.append(f"Technical detail: {m['technical_error']}")
    lines.extend(["", m["note"]])
    if m["dashboard_url"]:
        lines.append(f"Open dashboard: {m['dashboard_url']}")
    lines.extend(["", "— PulseWatch Uptime Monitor"])
    return "\n".join(lines)


def _render_html_email(m: dict) -> str:
    e = html.escape
    rows_html = []
    for idx, (label, value) in enumerate(m["rows"]):
        bg = "#f8fafc" if idx % 2 == 0 else "#ffffff"
        if label == "Website":
            val_html = (
                f'<a href="{e(value, quote=True)}" '
                f'style="color:#15803d;text-decoration:none;font-family:ui-monospace,Consolas,monospace;font-size:13px;word-break:break-all;">'
                f"{e(value)}</a>"
            )
        else:
            val_html = f'<span style="color:#0f172a;font-weight:600;font-size:13px;">{e(value)}</span>'
        rows_html.append(
            f'<tr style="background:{bg};">'
            f'<td style="padding:10px 14px;color:#64748b;font-size:13px;border-bottom:1px solid #e2e8f0;width:36%;">{e(label)}</td>'
            f'<td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{val_html}</td>'
            f"</tr>"
        )

    tech_block = ""
    if m["technical_error"]:
        tech_block = (
            f'<p style="margin:12px 0 0;font-size:12px;color:#64748b;">'
            f'<strong>Technical detail:</strong> '
            f'<span style="font-family:ui-monospace,Consolas,monospace;">{e(m["technical_error"])}</span>'
            f"</p>"
        )

    dashboard_btn = ""
    if m["dashboard_url"]:
        dashboard_btn = (
            f'<a href="{e(m["dashboard_url"], quote=True)}" '
            f'style="display:inline-block;padding:10px 18px;border-radius:999px;background:#ffffff;'
            f'color:#0f172a;border:1px solid #cbd5e1;text-decoration:none;font-size:13px;font-weight:600;margin-left:8px;">'
            f"Open Dashboard</a>"
        )

    return f"""<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:0;background:#f6f9f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f6f9f7;padding:28px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="padding:20px 24px;border-bottom:1px solid #e2e8f0;">
                <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#16a34a;margin-right:8px;vertical-align:middle;"></span>
                <span style="font-size:15px;font-weight:700;color:#0f172a;vertical-align:middle;">PulseWatch</span>
                <span style="float:right;display:inline-block;padding:4px 10px;border-radius:999px;background:{m['tint']};border:1px solid {m['border']};color:{m['accent']};font-size:11px;font-weight:700;letter-spacing:0.04em;">{e(m['badge'])}</span>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;">
                <h1 style="margin:0 0 12px;font-size:21px;line-height:1.3;color:#0f172a;">{e(m['headline'])}</h1>
                <div style="padding:12px 14px;border-radius:10px;background:{m['tint']};border:1px solid {m['border']};color:#1e293b;font-size:14px;line-height:1.5;margin-bottom:18px;">
                  {e(m['explanation'])}
                </div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;border-collapse:separate;">
                  {"".join(rows_html)}
                </table>
                {tech_block}
                <p style="margin:18px 0 20px;font-size:13px;color:#475569;line-height:1.55;">
                  {e(m['note'])}
                </p>
                <div>
                  <a href="{e(m['target_url'], quote=True)}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:{m['accent']};color:#ffffff;text-decoration:none;font-size:13px;font-weight:600;">Visit Website</a>
                  {dashboard_btn}
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
                Sent by PulseWatch &bull; You only receive alerts when a monitor changes state.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>"""


def _render_telegram_html(m: dict) -> str:
    e = html.escape
    lines = [
        f"{m['emoji']} <b>{e(m['badge'])}</b>",
        f"<b>{e(m['headline'])}</b>",
        "",
        e(m["explanation"]),
        "",
        f"🌐 <b>URL:</b> <a href=\"{e(m['target_url'], quote=True)}\">{e(m['target_url'])}</a>",
        f"📡 <b>Status:</b> <code>{e(m['status_label'])}</code>",
        f"⚡ <b>Response:</b> <code>{e(m['latency_label'])}</code>",
    ]
    if m["downtime_label"]:
        lines.append(f"⏱ <b>Downtime:</b> <code>{e(m['downtime_label'])}</code>")
    lines.append(f"🕒 <b>Time:</b> {e(m['ts_str'])}")

    if m["technical_error"]:
        lines.append(f"🔍 <b>Detail:</b> <code>{e(m['technical_error'][:180])}</code>")

    lines.extend(["", f"<i>{e(m['note'])}</i>"])
    if m["dashboard_url"]:
        lines.append(f"📊 <a href=\"{e(m['dashboard_url'], quote=True)}\">Open in PulseWatch</a>")
    return "\n".join(lines)


def _send_email_sync(
    to_addr: str,
    subject: str,
    plain_body: str,
    html_body: str,
    config: dict,
) -> None:
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = f"PulseWatch <{config['from_addr']}>"
    msg["To"] = to_addr
    msg.set_content(plain_body)
    msg.add_alternative(html_body, subtype="html")

    if config["use_ssl"]:
        with smtplib.SMTP_SSL(config["host"], config["port"], timeout=15) as server:
            if config["user"] and config["password"]:
                server.login(config["user"], config["password"])
            server.send_message(msg)
    else:
        with smtplib.SMTP(config["host"], config["port"], timeout=15) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            if config["user"] and config["password"]:
                server.login(config["user"], config["password"])
            server.send_message(msg)


async def send_telegram_alert(chat_id: str, html_text: str, token: str) -> None:
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    async with httpx.AsyncClient(timeout=10) as client:
        resp = await client.post(
            url,
            json={
                "chat_id": chat_id,
                "text": html_text,
                "parse_mode": "HTML",
                "disable_web_page_preview": True,
            },
        )
        resp.raise_for_status()


async def send_target_alert(
    *,
    event: str,
    target_name: str,
    target_url: str,
    target_id: int | None = None,
    alert_email: str | None = None,
    telegram_chat_id: str | None = None,
    status_code: int | None = None,
    response_time_ms: int | None = None,
    error: str | None = None,
    checked_at: datetime | None = None,
    downtime_seconds: float | None = None,
    check_interval_seconds: int | None = None,
    down_retry_seconds: int = 60,
) -> dict[str, str]:
    """Send rich, human-readable notifications via all configured channels for a target."""
    model = _build_alert_model(
        event=event,
        target_id=target_id,
        target_name=target_name,
        target_url=target_url,
        status_code=status_code,
        response_time_ms=response_time_ms,
        error=error,
        checked_at=checked_at,
        downtime_seconds=downtime_seconds,
        check_interval_seconds=check_interval_seconds,
        down_retry_seconds=down_retry_seconds,
    )
    plain_body = _render_plain_text(model)
    html_body = _render_html_email(model)
    tg_html = _render_telegram_html(model)

    results: dict[str, str] = {}

    if alert_email:
        smtp_cfg = get_smtp_config()
        if smtp_cfg is None:
            results["email"] = "not_configured"
        else:
            try:
                await asyncio.to_thread(
                    _send_email_sync,
                    alert_email,
                    model["subject"],
                    plain_body,
                    html_body,
                    smtp_cfg,
                )
                results["email"] = "sent"
            except Exception as exc:
                logger.exception(
                    "Failed to send email alert to %s for %s",
                    alert_email,
                    target_name,
                )
                results["email"] = f"error: {exc}"
    else:
        results["email"] = "skipped"

    if telegram_chat_id:
        tg_token = get_telegram_token()
        if tg_token is None:
            results["telegram"] = "not_configured"
        else:
            try:
                await send_telegram_alert(telegram_chat_id, tg_html, tg_token)
                results["telegram"] = "sent"
            except Exception as exc:
                logger.exception(
                    "Failed to send Telegram alert to %s for %s",
                    telegram_chat_id,
                    target_name,
                )
                results["telegram"] = f"error: {exc}"
    else:
        results["telegram"] = "skipped"

    return results

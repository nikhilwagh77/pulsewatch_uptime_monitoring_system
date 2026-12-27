# PulseWatch

Open-source uptime monitoring built with **FastAPI**, **SQLAlchemy 2.0**, and **PostgreSQL**.

Add any `http://` or `https://` website or API, monitor availability and latency with adaptive smart scheduling, view interactive response-time charts, share a sanitized public status page, and get plain-English outage & recovery alerts via **Email (SMTP)** and **Telegram**.

## Features

- **Adaptive smart scheduling:** Healthy sites check on your chosen interval (`1m`–`6h`, default `5m`). Down sites automatically retry every `60s` so recoveries are caught fast.
- **Rich, anti-spam alerts:** Branded HTML email + Telegram Bot messages translated into plain English (HTTP codes, timeouts, DNS, SSL errors) with exact downtime duration on recovery. Alerts fire **only on state transitions** (`UP ↔ DOWN`).
- **Multi-user auth & ownership:** Email/password (`scrypt` + salted hashes) and **Google OAuth 2.0**, DB-backed hashed sessions (`HttpOnly` cookies + `Bearer` tokens), and strict per-user ownership so nobody can modify or delete another user's monitors.
- **Zero-build web UI:** Responsive Electric Midnight dashboard served directly by FastAPI:
  - `/` — Landing page with interactive preview, floating integration cloud, API examples, and FAQ
  - `/login` & `/signup` — Dedicated auth screens with Google Sign-In & optional first-URL onboarding
  - `/app` — Full dashboard with KPI cards, search/filters, Monitor Detail view, SVG latency chart, Incidents log, and Test Notification
  - `/status` — Sanitized read-only public status page (never exposes emails, Telegram IDs, or owner info)
  - `/docs` — Interactive OpenAPI / Swagger REST API docs
- **Performance:** Single-query batched `GET /api/dashboard` (SQL window function), `GZipMiddleware`, static cache headers, single-`JOIN` session lookup with short-lived cache, and stale-while-revalidate dashboard loading.

## Quick Start (Local)

### 1. Create a virtual environment & install dependencies
```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```
*(On macOS/Linux: `source .venv/bin/activate`)*

### 2. Configure environment variables
Copy `.env.example` to `.env` and fill in your PostgreSQL connection string:
```powershell
Copy-Item .env.example .env
```
Required:
- `DATABASE_URL` — e.g. `postgresql+psycopg://USER:PASSWORD@HOST/DBNAME?sslmode=require` (Neon, Supabase, or local Postgres)

Optional:
- **Email alerts:** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_USE_SSL`
- **Telegram alerts:** `TELEGRAM_BOT_TOKEN` (from `@BotFather`)
- **Google Sign-In:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (add `http://127.0.0.1:8000/api/auth/google/callback` to Authorized redirect URIs)
- **Scheduling:** `CHECK_INTERVAL_SECONDS` (`300`), `DOWN_CHECK_INTERVAL_SECONDS` (`60`), `SCHEDULER_TICK_SECONDS` (`30`), `REQUEST_TIMEOUT_SECONDS` (`10`), `ENABLE_SCHEDULER` (`true`)
- **Alert links:** `APP_BASE_URL` (adds a direct dashboard button to Email/Telegram alerts)

### 3. Run the server
```powershell
uvicorn main:app --reload
```
Tables and new columns are created safely on startup. Open:
- `http://127.0.0.1:8000` — Landing page
- `http://127.0.0.1:8000/login` — Sign in / Create account
- `http://127.0.0.1:8000/app` — Monitoring dashboard
- `http://127.0.0.1:8000/status` — Public status page
- `http://127.0.0.1:8000/docs` — REST API docs

## API Overview

| Endpoint | Auth | Description |
| --- | --- | --- |
| `GET /health` | Public | Server health check |
| `GET /health/db` | Public | PostgreSQL connectivity check |
| `GET /api/status` | Public | Sanitized public status feed |
| `POST /api/auth/register` | Public | Create account |
| `POST /api/auth/login` | Public | Sign in (returns cookie + Bearer token) |
| `POST /api/auth/logout` | Cookie/Token | Revoke session |
| `GET /api/auth/me` | Required | Current user profile |
| `GET /api/auth/google/login` | Public | Start Google OAuth 2.0 flow |
| `GET /api/dashboard` | Required | Batched summary, stats & recent checks |
| `GET /api/incidents` | Required | Recent failed checks for your monitors |
| `GET / POST /targets` | Required | List or create your monitors |
| `GET / PATCH / DELETE /targets/{id}` | Owner | Read, edit, pause/resume, or delete a monitor |
| `POST /targets/{id}/check` | Owner | Trigger an immediate check |
| `POST /targets/{id}/test-alert` | Owner | Send a test Email/Telegram alert |
| `GET /targets/{id}/checks` | Owner | Check history (`?limit=1..500`) |
| `GET /targets/{id}/stats` | Owner | Aggregated uptime & latency stats |

## Deployment Notes

Single-service deploy command (Render, Railway, Fly.io, VPS):
```bash
uvicorn main:app --host 0.0.0.0 --port $PORT
```
1. Set **`COOKIE_SECURE=true`** when serving over HTTPS.
2. Run **1 worker** when using the built-in background scheduler (`ENABLE_SCHEDULER=true`).
3. Add `https://<your-domain>/api/auth/google/callback` to Google Cloud Console's Authorized redirect URIs and set **`APP_BASE_URL=https://<your-domain>`**.
4. Note: Free tiers that sleep when idle pause the in-process scheduler while asleep, and some PaaS free tiers block outbound SMTP ports (`465`/`587`)—Telegram works over HTTPS port `443` everywhere.

## Security Notes

- Never commit `.env` (already ignored in `.gitignore`).
- Before opening sign-ups to the public internet, consider adding SSRF protection (blocking `localhost` and private IP ranges) and rate limiting on auth endpoints.

## License

MIT License — see [LICENSE](LICENSE) for details.


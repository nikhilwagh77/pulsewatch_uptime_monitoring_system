const AUTO_REFRESH_MS = 30000;
const SPARK_COUNT = 24;

let dashboardData = null;
let currentUser = null;
let authMode = "login";
let currentView = "monitors";
let currentFilter = "all";
let currentLogFilter = "all";
let selectedTargetId = null;
let selectedTargetChecks = [];
let editingTarget = null;
let googleAuthEnabled = false;
let notificationStatus = { email_configured: false, telegram_configured: false };
let toastTimer = null;
let deleteConfirmTimer = null;

// Auth Elements
const authScreen = document.getElementById("auth-screen");
const appShell = document.getElementById("app-shell");
const authHeading = document.getElementById("auth-heading");
const authSub = document.getElementById("auth-sub");
const authForm = document.getElementById("auth-form");
const onboardingUrlBox = document.getElementById("onboarding-url-box");
const authFirstUrl = document.getElementById("auth-first-url");
const authEmail = document.getElementById("auth-email");
const authPassword = document.getElementById("auth-password");
const authError = document.getElementById("auth-error");
const authSubmit = document.getElementById("auth-submit");
const authSwitchText = document.getElementById("auth-switch-text");
const authSwitchBtn = document.getElementById("auth-switch-btn");
const googleAuthBtn = document.getElementById("google-auth-btn");
const googleAuthLabel = document.getElementById("google-auth-label");
const sidebarUserEmail = document.getElementById("sidebar-user-email");

// Shell Elements
const sidebar = document.getElementById("sidebar");
const sidebarBackdrop = document.getElementById("sidebar-backdrop");
const topbarTitle = document.getElementById("topbar-title");
const dbStatusEl = document.getElementById("db-status");
const refreshBtn = document.getElementById("refresh-btn");
const sidebarIntervalEl = document.getElementById("sidebar-interval");
const incidentBadgeEl = document.getElementById("incident-badge");

const viewMonitors = document.getElementById("view-monitors");
const viewDetail = document.getElementById("view-detail");
const viewIncidents = document.getElementById("view-incidents");

const kpiTotal = document.getElementById("kpi-total");
const kpiTotalSub = document.getElementById("kpi-total-sub");
const kpiUp = document.getElementById("kpi-up");
const kpiDown = document.getElementById("kpi-down");
const kpiUptime = document.getElementById("kpi-uptime");
const kpiLatencySub = document.getElementById("kpi-latency-sub");

const searchInput = document.getElementById("search-input");
const monitorsListEl = document.getElementById("monitors-list");
const incidentsTbody = document.getElementById("incidents-tbody");

// Detail View Elements
const detailOrb = document.getElementById("detail-orb");
const detailName = document.getElementById("detail-name");
const detailUrl = document.getElementById("detail-url");
const detailIntervalTag = document.getElementById("detail-interval-tag");
const detailStatus = document.getElementById("detail-status");
const detailStatusSub = document.getElementById("detail-status-sub");
const detailLastChecked = document.getElementById("detail-last-checked");
const detailScheduleSub = document.getElementById("detail-schedule-sub");
const detailSparkPct = document.getElementById("detail-spark-pct");
const detailSparkWrap = document.getElementById("detail-spark-wrap");
const detailSparkSub = document.getElementById("detail-spark-sub");
const detailUptime = document.getElementById("detail-uptime");
const detailLatency = document.getElementById("detail-latency");
const detailChecksTotal = document.getElementById("detail-checks-total");
const detailChecksSub = document.getElementById("detail-checks-sub");
const detailChecksDown = document.getElementById("detail-checks-down");
const detailActive = document.getElementById("detail-active");
const detailUpEvery = document.getElementById("detail-up-every");
const detailDownEvery = document.getElementById("detail-down-every");
const detailCreated = document.getElementById("detail-created");
const detailCheckBtn = document.getElementById("detail-check-btn");
const detailTestAlertBtn = document.getElementById("detail-test-alert-btn");
const detailToggleBtn = document.getElementById("detail-toggle-btn");
const detailEditBtn = document.getElementById("detail-edit-btn");
const detailDeleteBtn = document.getElementById("detail-delete-btn");
const detailAlertsBar = document.getElementById("detail-alerts-bar");
const latencyChartWrap = document.getElementById("latency-chart-wrap");
const chartTooltip = document.getElementById("chart-tooltip");
const detailTbody = document.getElementById("detail-tbody");

// Modals
const addDialog = document.getElementById("add-dialog");
const addForm = document.getElementById("add-form");
const addName = document.getElementById("add-name");
const addUrl = document.getElementById("add-url");
const addInterval = document.getElementById("add-interval");
const addEmail = document.getElementById("add-email");
const addTelegram = document.getElementById("add-telegram");
const addAlertHint = document.getElementById("add-alert-hint");
const addError = document.getElementById("add-error");
const submitAddBtn = document.getElementById("submit-add-btn");

const editDialog = document.getElementById("edit-dialog");
const editForm = document.getElementById("edit-form");
const editName = document.getElementById("edit-name");
const editInterval = document.getElementById("edit-interval");
const editEmail = document.getElementById("edit-email");
const editTelegram = document.getElementById("edit-telegram");
const editActive = document.getElementById("edit-active");
const editError = document.getElementById("edit-error");
const submitEditBtn = document.getElementById("submit-edit-btn");

const toastEl = document.getElementById("toast");

function showToast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle("error", isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 3400);
}

async function apiFetch(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (response.status === 204) return null;
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const detail =
      (body && typeof body.detail === "string" && body.detail) ||
      (body && Array.isArray(body.detail) && body.detail[0]?.msg) ||
      `Request failed (${response.status})`;
    const err = new Error(detail);
    err.status = response.status;
    throw err;
  }
  return body;
}

function setAuthMode(mode) {
  authMode = mode;
  authError.hidden = true;
  authFirstUrl.classList.remove("input-error");

  const isRegister = mode === "register";
  onboardingUrlBox.hidden = !isRegister;
  authHeading.textContent = isRegister ? "Start monitoring now." : "Welcome back!";
  authSub.textContent = isRegister
    ? "Create a free private account—optionally add your first website link right away."
    : "Sign in to manage your monitors. Only you can edit or delete URLs you add.";
  authSubmit.textContent = isRegister ? "Create free account" : "Log in with email";
  googleAuthLabel.textContent = isRegister ? "Sign up with Google" : "Continue with Google";
  authPassword.autocomplete = "new-password";
  authSwitchText.textContent = isRegister ? "Already have an account?" : "Don't have an account yet?";
  authSwitchBtn.textContent = isRegister ? "Log in" : "Create one free";

  if (window.location.pathname === "/login" || window.location.pathname === "/signup") {
    const targetPath = isRegister ? "/signup" : "/login";
    if (window.location.pathname !== targetPath) {
      window.history.replaceState({}, "", targetPath);
    }
  }

  document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.authMode === mode);
  });
}

function clearAuthFields() {
  authForm.reset();
  authEmail.value = "";
  authPassword.value = "";
  authFirstUrl.value = "";
  authEmail.setAttribute("readonly", "readonly");
  authPassword.setAttribute("readonly", "readonly");
}

function setSignedInHint(isSignedIn, user = null) {
  try {
    if (isSignedIn) {
      localStorage.setItem("pw_signed_in", "1");
      if (user) sessionStorage.setItem("pw_cached_user", JSON.stringify(user));
    } else {
      localStorage.removeItem("pw_signed_in");
      sessionStorage.removeItem("pw_cached_user");
      sessionStorage.removeItem("pw_cached_dashboard");
    }
  } catch {}
}

function showAuthScreen() {
  currentUser = null;
  dashboardData = null;
  setSignedInHint(false);
  appShell.hidden = true;
  authScreen.hidden = false;
  clearAuthFields();
  setAuthMode(authMode);
}

function showAppShell(user) {
  currentUser = user;
  setSignedInHint(true, user);
  sidebarUserEmail.textContent = user.email;
  authScreen.hidden = true;
  appShell.hidden = false;
}

function statusMeta(target, stats) {
  if (!target.is_active) return { label: "Paused", cls: "paused" };
  if (!stats || stats.last_is_up === null) return { label: "Pending", cls: "pending" };
  return stats.last_is_up ? { label: "Up", cls: "up" } : { label: "Down", cls: "down" };
}

function formatInterval(seconds) {
  if (!seconds) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${Math.round(seconds / 3600)}h`;
}

function formatRelative(iso) {
  if (!iso) return "Never";
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return new Date(iso).toLocaleDateString();
}

function makeBadge(label, cls) {
  const pill = document.createElement("span");
  pill.className = `status-pill ${cls}`;
  pill.textContent = label;
  return pill;
}

function makeSparkline(checks, count = SPARK_COUNT, wide = false) {
  const wrap = document.createElement("div");
  wrap.className = `spark-bars${wide ? " wide" : ""}`;
  wrap.title = `Last ${count} checks (oldest → newest)`;
  const ordered = [...checks].slice(0, count).reverse();
  const pad = Math.max(0, count - ordered.length);

  for (let i = 0; i < pad; i++) {
    const bar = document.createElement("span");
    bar.className = "spark-bar";
    bar.title = "No check yet";
    wrap.appendChild(bar);
  }
  for (const c of ordered) {
    const bar = document.createElement("span");
    bar.className = `spark-bar ${c.is_up ? "up" : "down"}`;
    const code = c.status_code ?? "ERR";
    const ms = c.response_time_ms !== null ? `${c.response_time_ms}ms` : "n/a";
    bar.title = `${c.is_up ? "UP" : "DOWN"} • ${code} • ${ms} • ${new Date(c.checked_at).toLocaleString()}`;
    wrap.appendChild(bar);
  }
  return wrap;
}

function makeMetric(value, label) {
  const div = document.createElement("div");
  div.className = "metric";
  const v = document.createElement("span");
  v.className = "metric-value";
  v.textContent = value;
  const l = document.createElement("span");
  l.className = "metric-label";
  l.textContent = label;
  div.append(v, l);
  return div;
}

function orbSvg(cls) {
  if (cls === "up") {
    return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>';
  }
  if (cls === "down") {
    return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
  }
  if (cls === "paused") {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="9" y1="6" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="18"/></svg>';
  }
  return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="7"/></svg>';
}

function deriveFriendlyName(urlStr) {
  try {
    const u = new URL(urlStr);
    return u.hostname.replace(/^www\./, "").slice(0, 100) || "My Website";
  } catch {
    return "My Website";
  }
}

function setMobileSidebar(open) {
  sidebar.classList.toggle("open", open);
  sidebarBackdrop.classList.toggle("open", open);
}

function setView(view) {
  currentView = view;
  viewMonitors.hidden = view !== "monitors";
  viewDetail.hidden = view !== "detail";
  viewIncidents.hidden = view !== "incidents";

  const activeEl = view === "monitors" ? viewMonitors : view === "detail" ? viewDetail : viewIncidents;
  activeEl.classList.remove("view-enter");
  void activeEl.offsetWidth;
  activeEl.classList.add("view-enter");

  document.getElementById("nav-monitors").classList.toggle("active", view === "monitors" || view === "detail");
  document.getElementById("nav-incidents").classList.toggle("active", view === "incidents");

  if (view === "monitors") topbarTitle.textContent = "Monitoring";
  else if (view === "incidents") topbarTitle.textContent = "Incidents";
  else topbarTitle.textContent = "Monitor Detail";

  setMobileSidebar(false);
}

async function checkDbHealth() {
  try {
    await apiFetch("/health/db");
    dbStatusEl.className = "status-pill up";
    dbStatusEl.textContent = "DB Connected";
  } catch {
    dbStatusEl.className = "status-pill down";
    dbStatusEl.textContent = "DB Offline";
  }
}

function renderSummary(summary) {
  kpiTotal.textContent = String(summary.total_monitors);
  kpiTotalSub.textContent = `${summary.paused_monitors} paused • ${summary.pending_monitors} pending`;
  kpiUp.textContent = String(summary.up_monitors);
  kpiDown.textContent = String(summary.down_monitors);
  kpiUptime.textContent = summary.overall_uptime_percent !== null ? `${summary.overall_uptime_percent.toFixed(1)}%` : "—";
  kpiLatencySub.textContent = summary.avg_response_time_ms !== null
    ? `Avg speed ${Math.round(summary.avg_response_time_ms)}ms`
    : "Avg speed —";

  incidentBadgeEl.hidden = summary.down_monitors === 0;
  incidentBadgeEl.textContent = String(summary.down_monitors);
}

function renderMonitorsList() {
  monitorsListEl.innerHTML = "";
  if (!dashboardData) return;

  const query = searchInput.value.trim().toLowerCase();
  const filtered = dashboardData.monitors.filter(({ target, stats }) => {
    const meta = statusMeta(target, stats);
    if (currentFilter !== "all" && meta.cls !== currentFilter) return false;
    if (!query) return true;
    return target.name.toLowerCase().includes(query) || target.url.toLowerCase().includes(query);
  });

  if (dashboardData.monitors.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const strong = document.createElement("strong");
    strong.textContent = "Welcome! Add your first website";
    empty.append(
      strong,
      document.createTextNode('Click "+ Add Monitor" in the top right and paste any URL to start tracking uptime.')
    );
    monitorsListEl.appendChild(empty);
    return;
  }

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "No monitors match your search or filter.";
    monitorsListEl.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const { target, stats, recent_checks } = item;
    const row = document.createElement("div");
    row.className = "monitor-row clickable";
    row.addEventListener("click", (e) => {
      if (e.target.closest("button, a")) return;
      openDetail(target.id);
    });

    const info = document.createElement("div");
    info.className = "monitor-info";
    const line = document.createElement("div");
    line.className = "monitor-title-line";
    const meta = statusMeta(target, stats);
    const nameEl = document.createElement("span");
    nameEl.className = "monitor-name";
    nameEl.textContent = target.name;
    line.append(makeBadge(meta.label, meta.cls), nameEl);

    const urlEl = document.createElement("a");
    urlEl.className = "monitor-url";
    urlEl.href = target.url;
    urlEl.target = "_blank";
    urlEl.rel = "noopener noreferrer";
    urlEl.textContent = target.url;
    info.append(line, urlEl);

    const metrics = document.createElement("div");
    metrics.className = "monitor-metrics";
    metrics.append(
      makeMetric(stats.uptime_percent !== null ? `${stats.uptime_percent.toFixed(1)}%` : "—", "Uptime"),
      makeMetric(stats.avg_response_time_ms !== null ? `${Math.round(stats.avg_response_time_ms)}ms` : "—", "Avg"),
      makeMetric(formatInterval(target.check_interval_seconds), "Every"),
      makeMetric(formatRelative(stats.last_checked_at), "Checked")
    );

    const actions = document.createElement("div");
    actions.className = "monitor-actions";

    const checkBtn = document.createElement("button");
    checkBtn.className = "btn btn-secondary btn-sm";
    checkBtn.type = "button";
    checkBtn.textContent = "Check";
    checkBtn.addEventListener("click", async () => {
      checkBtn.disabled = true;
      checkBtn.textContent = "Checking…";
      try {
        const res = await apiFetch(`/targets/${target.id}/check`, { method: "POST" });
        showToast(
          res.is_up
            ? `${target.name} is UP (${res.status_code}, ${res.response_time_ms}ms)`
            : `${target.name} is DOWN (${res.error || res.status_code})`,
          !res.is_up
        );
        await loadDashboard();
      } catch (err) {
        showToast(err.message, true);
        checkBtn.disabled = false;
        checkBtn.textContent = "Check";
      }
    });

    const editBtn = document.createElement("button");
    editBtn.className = "btn btn-ghost btn-sm";
    editBtn.type = "button";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openEditDialog(target));

    actions.append(checkBtn, editBtn);
    row.append(info, makeSparkline(recent_checks), metrics, actions);
    monitorsListEl.appendChild(row);
  }
}

function renderLatencyChart(checks) {
  latencyChartWrap.innerHTML = "";
  const valid = [...checks].reverse().filter((c) => c.response_time_ms !== null);

  if (valid.length < 2) {
    const empty = document.createElement("div");
    empty.className = "chart-empty";
    empty.textContent = valid.length === 0
      ? "Click Check Now twice (or wait for scheduled checks) to see your response-time graph."
      : `First check recorded (${valid[0].response_time_ms}ms). One more check will draw your chart.`;
    latencyChartWrap.appendChild(empty);
    chartTooltip.textContent = "Waiting for more data points";
    return;
  }

  const width = 760;
  const height = 196;
  const padX = 40;
  const padY = 18;
  const maxMs = Math.max(...valid.map((c) => c.response_time_ms), 10);

  const xAt = (i) => padX + (i / (valid.length - 1)) * (width - padX * 2);
  const yAt = (ms) => height - padY - (ms / maxMs) * (height - padY * 2);

  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "latency-chart");
  svg.setAttribute("preserveAspectRatio", "none");

  const defs = document.createElementNS(ns, "defs");
  const grad = document.createElementNS(ns, "linearGradient");
  grad.setAttribute("id", "latGrad");
  grad.setAttribute("x1", "0");
  grad.setAttribute("x2", "0");
  grad.setAttribute("y1", "0");
  grad.setAttribute("y2", "1");
  const s1 = document.createElementNS(ns, "stop");
  s1.setAttribute("offset", "0%");
  s1.setAttribute("stop-color", "#34d399");
  s1.setAttribute("stop-opacity", "0.28");
  const s2 = document.createElementNS(ns, "stop");
  s2.setAttribute("offset", "100%");
  s2.setAttribute("stop-color", "#7c5cff");
  s2.setAttribute("stop-opacity", "0");
  grad.append(s1, s2);
  defs.appendChild(grad);
  svg.appendChild(defs);

  for (const frac of [0, 0.5, 1]) {
    const val = Math.round(maxMs * frac);
    const y = yAt(val);
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", String(padX));
    line.setAttribute("x2", String(width - padX));
    line.setAttribute("y1", String(y));
    line.setAttribute("y2", String(y));
    line.setAttribute("stroke", "rgba(255,255,255,0.08)");
    line.setAttribute("stroke-dasharray", "3 4");
    svg.appendChild(line);

    const txt = document.createElementNS(ns, "text");
    txt.setAttribute("x", String(padX - 6));
    txt.setAttribute("y", String(y + 4));
    txt.setAttribute("text-anchor", "end");
    txt.setAttribute("fill", "#8b9ab5");
    txt.setAttribute("font-size", "10");
    txt.setAttribute("font-family", "ui-monospace, monospace");
    txt.textContent = `${val}`;
    svg.appendChild(txt);
  }

  const linePts = valid.map((c, i) => `${xAt(i).toFixed(1)},${yAt(c.response_time_ms).toFixed(1)}`);
  const area = document.createElementNS(ns, "path");
  area.setAttribute(
    "d",
    `M ${xAt(0).toFixed(1)},${(height - padY).toFixed(1)} L ${linePts.join(" L ")} L ${xAt(valid.length - 1).toFixed(1)},${(height - padY).toFixed(1)} Z`
  );
  area.setAttribute("fill", "url(#latGrad)");
  svg.appendChild(area);

  const polyline = document.createElementNS(ns, "polyline");
  polyline.setAttribute("fill", "none");
  polyline.setAttribute("stroke", "#34d399");
  polyline.setAttribute("stroke-width", "2.4");
  polyline.setAttribute("stroke-linejoin", "round");
  polyline.setAttribute("points", linePts.join(" "));
  svg.appendChild(polyline);

  valid.forEach((c, i) => {
    const circle = document.createElementNS(ns, "circle");
    circle.setAttribute("cx", xAt(i).toFixed(1));
    circle.setAttribute("cy", yAt(c.response_time_ms).toFixed(1));
    circle.setAttribute("r", "4");
    circle.setAttribute("fill", c.is_up ? "#34d399" : "#fb7185");
    circle.setAttribute("stroke", "#0f1525");
    circle.setAttribute("stroke-width", "1.5");
    circle.style.cursor = "pointer";
    circle.addEventListener("mouseenter", () => {
      chartTooltip.textContent = `${c.response_time_ms}ms • HTTP ${c.status_code ?? "ERR"} • ${new Date(c.checked_at).toLocaleString()}`;
    });
    svg.appendChild(circle);
  });

  chartTooltip.textContent = `Peak ${maxMs}ms • hover dots to inspect`;
  latencyChartWrap.appendChild(svg);
}

function renderDetailLogTable() {
  detailTbody.innerHTML = "";
  const rows = currentLogFilter === "down"
    ? selectedTargetChecks.filter((c) => !c.is_up)
    : selectedTargetChecks;

  if (rows.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.className = "muted";
    td.style.padding = "24px 16px";
    td.textContent = currentLogFilter === "down" ? "No failed checks recorded." : "No checks recorded yet.";
    tr.appendChild(td);
    detailTbody.appendChild(tr);
    return;
  }

  for (const c of rows) {
    const tr = document.createElement("tr");
    const st = document.createElement("td");
    st.appendChild(makeBadge(c.is_up ? "Up" : "Down", c.is_up ? "up" : "down"));
    const code = document.createElement("td");
    code.className = "mono";
    code.textContent = c.status_code ?? "—";
    const lat = document.createElement("td");
    lat.className = "mono";
    lat.textContent = c.response_time_ms !== null ? `${c.response_time_ms}ms` : "—";
    const ts = document.createElement("td");
    ts.textContent = new Date(c.checked_at).toLocaleString();
    const err = document.createElement("td");
    err.className = c.error ? "text-down" : "muted";
    err.textContent = c.error || "—";
    tr.append(st, code, lat, ts, err);
    detailTbody.appendChild(tr);
  }
}

const GMAIL_ICON_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22 6v12a2 2 0 0 1-2 2h-2V9.5l-6 4.5-6-4.5V20H4a2 2 0 0 1-2-2V6c0-1.6 1.82-2.51 3.1-1.55L12 9.6l6.9-5.15C20.18 3.49 22 4.4 22 6z"/><path fill="#34A853" d="M20 20h-2V9.5l4-3V18a2 2 0 0 1-2 2z"/><path fill="#FBBC05" d="M6 20H4a2 2 0 0 1-2-2V6.5l4 3V20z"/><path fill="#EA4335" d="M12 14L2 6.5V6c0-1.6 1.82-2.51 3.1-1.55L12 9.6l6.9-5.15C20.18 3.49 22 4.4 22 6v.5L12 14z"/></svg>';
const TELEGRAM_ICON_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#26A5E4" d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0h-.056zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>';

function renderDetailAlertsBar(target) {
  detailAlertsBar.innerHTML = "";

  if (target.alert_email) {
    const tag = document.createElement("div");
    tag.className = "alert-tag";
    const left = document.createElement("span");
    left.className = "alert-tag-left";
    left.innerHTML = GMAIL_ICON_SVG;
    const text = document.createElement("span");
    text.textContent = target.alert_email;
    left.appendChild(text);
    const badge = document.createElement("span");
    badge.className = notificationStatus.email_configured ? "text-up" : "text-paused";
    badge.style.fontWeight = "700";
    badge.style.fontSize = "0.7rem";
    badge.textContent = notificationStatus.email_configured ? "Ready" : "SMTP off";
    tag.append(left, badge);
    detailAlertsBar.appendChild(tag);
  }
  if (target.telegram_chat_id) {
    const tag = document.createElement("div");
    tag.className = "alert-tag";
    const left = document.createElement("span");
    left.className = "alert-tag-left";
    left.innerHTML = TELEGRAM_ICON_SVG;
    const text = document.createElement("span");
    text.className = "mono";
    text.textContent = target.telegram_chat_id;
    left.appendChild(text);
    const badge = document.createElement("span");
    badge.className = notificationStatus.telegram_configured ? "text-up" : "text-paused";
    badge.style.fontWeight = "700";
    badge.style.fontSize = "0.7rem";
    badge.textContent = notificationStatus.telegram_configured ? "Ready" : "Bot off";
    tag.append(left, badge);
    detailAlertsBar.appendChild(tag);
  }
  if (!target.alert_email && !target.telegram_chat_id) {
    const none = document.createElement("p");
    none.className = "muted";
    none.style.margin = "0";
    none.style.fontSize = "0.82rem";
    none.textContent = "No alerts configured yet. Add Gmail/Email or Telegram chat ID to get outage notifications.";
    detailAlertsBar.appendChild(none);
  }
  detailTestAlertBtn.disabled = !target.alert_email && !target.telegram_chat_id;
}

function updateAddAlertHint() {
  const ready = [];
  if (notificationStatus.email_configured) ready.push("Email");
  if (notificationStatus.telegram_configured) ready.push("Telegram");
  addAlertHint.textContent = ready.length
    ? `Ready to deliver via: ${ready.join(" & ")}. Sent only when status changes.`
    : "Tip: Set SMTP_* or TELEGRAM_BOT_TOKEN in .env to enable live delivery.";
}

async function loadNotificationStatus() {
  try {
    notificationStatus = await apiFetch("/api/notifications/status");
    updateAddAlertHint();
  } catch {
    // Non-blocking lookup.
  }
}

function populateDetailFields(entry) {
  const { target, stats } = entry;
  const meta = statusMeta(target, stats);
  const failedCount = Math.max(0, stats.total_checks - stats.up_checks);

  detailOrb.className = `status-orb ${meta.cls}`;
  detailOrb.innerHTML = orbSvg(meta.cls);
  detailName.textContent = target.name;
  detailUrl.href = target.url;
  detailUrl.textContent = target.url;
  detailIntervalTag.textContent = `Every ${formatInterval(target.check_interval_seconds)}`;

  detailStatus.textContent = meta.label;
  detailStatus.className = `kpi-value ${meta.cls === "up" ? "text-up" : meta.cls === "down" ? "text-down" : meta.cls === "paused" ? "text-paused" : ""}`;
  detailStatusSub.textContent = meta.cls === "up"
    ? "Responding normally"
    : meta.cls === "down"
    ? "Check failed — retrying fast"
    : meta.cls === "paused"
    ? "Monitoring paused"
    : "Waiting for first check";

  detailLastChecked.textContent = formatRelative(stats.last_checked_at);
  detailScheduleSub.textContent = `Checked every ${formatInterval(target.check_interval_seconds)}`;

  detailSparkPct.textContent = stats.uptime_percent !== null ? `${stats.uptime_percent.toFixed(1)}%` : "—";
  detailSparkPct.className = `mono ${stats.uptime_percent !== null && stats.uptime_percent < 99 ? "text-down" : "text-up"}`;
  detailSparkSub.textContent = `${failedCount} failure(s) recorded`;

  detailUptime.textContent = stats.uptime_percent !== null ? `${stats.uptime_percent.toFixed(2)}%` : "—";
  detailLatency.textContent = stats.avg_response_time_ms !== null ? `${Math.round(stats.avg_response_time_ms)} ms` : "—";
  detailChecksTotal.textContent = String(stats.total_checks);
  detailChecksSub.textContent = `${stats.up_checks} successful`;
  detailChecksDown.textContent = String(failedCount);
  detailChecksDown.className = `stat-mini-val ${failedCount > 0 ? "text-down" : ""}`;

  detailActive.textContent = target.is_active ? "Active" : "Paused";
  detailUpEvery.textContent = `Every ${formatInterval(target.check_interval_seconds)}`;
  detailDownEvery.textContent = `Every ${dashboardData.down_check_interval_seconds}s`;
  detailCreated.textContent = new Date(target.created_at).toLocaleDateString();

  detailToggleBtn.textContent = target.is_active ? "Pause" : "Resume";
  renderDetailAlertsBar(target);
}

async function openDetail(targetId) {
  selectedTargetId = targetId;
  let entry = dashboardData?.monitors.find((m) => m.target.id === targetId);
  if (!entry) {
    await loadDashboard();
    entry = dashboardData?.monitors.find((m) => m.target.id === targetId);
    if (!entry) {
      showToast("Monitor not found", true);
      setView("monitors");
      return;
    }
  }

  detailDeleteBtn.classList.remove("confirming");
  detailDeleteBtn.textContent = "Delete";
  populateDetailFields(entry);
  setView("detail");
  topbarTitle.textContent = entry.target.name;

  try {
    selectedTargetChecks = await apiFetch(`/targets/${targetId}/checks?limit=50`);
    renderLatencyChart(selectedTargetChecks);
    detailSparkWrap.innerHTML = "";
    detailSparkWrap.appendChild(makeSparkline(selectedTargetChecks, 20, true));
    renderDetailLogTable();
  } catch (err) {
    showToast(`Failed to load checks: ${err.message}`, true);
  }
}

async function loadIncidents() {
  incidentsTbody.innerHTML = "";
  try {
    const incidents = await apiFetch("/api/incidents?limit=50");
    if (incidents.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "muted";
      td.style.padding = "32px 16px";
      td.style.textAlign = "center";
      td.textContent = "No incidents recorded—all your monitors look healthy!";
      tr.appendChild(td);
      incidentsTbody.appendChild(tr);
      return;
    }

    for (const inc of incidents) {
      const tr = document.createElement("tr");

      const monTd = document.createElement("td");
      const link = document.createElement("button");
      link.type = "button";
      link.className = "btn btn-ghost btn-sm";
      link.style.padding = "0";
      link.style.color = "var(--text)";
      link.textContent = inc.target_name;
      link.addEventListener("click", () => openDetail(inc.target_id));
      const sub = document.createElement("div");
      sub.className = "mono muted";
      sub.style.fontSize = "0.74rem";
      sub.textContent = inc.target_url;
      monTd.append(link, sub);

      const codeTd = document.createElement("td");
      codeTd.className = "mono text-down";
      codeTd.textContent = inc.status_code ?? "ERR";

      const latTd = document.createElement("td");
      latTd.className = "mono";
      latTd.textContent = inc.response_time_ms !== null ? `${inc.response_time_ms}ms` : "—";

      const errTd = document.createElement("td");
      errTd.className = "text-down";
      errTd.textContent = inc.error || "Check failed";

      const timeTd = document.createElement("td");
      timeTd.textContent = new Date(inc.checked_at).toLocaleString();

      tr.append(monTd, codeTd, latTd, errTd, timeTd);
      incidentsTbody.appendChild(tr);
    }
  } catch (err) {
    showToast(`Failed to load incidents: ${err.message}`, true);
  }
}

async function loadDashboard() {
  refreshBtn.classList.add("spinning");
  try {
    dashboardData = await apiFetch(`/api/dashboard?checks_limit=${SPARK_COUNT}`);
    try {
      sessionStorage.setItem("pw_cached_dashboard", JSON.stringify(dashboardData));
    } catch {}
    sidebarIntervalEl.textContent = `Up: per monitor • Down: ${dashboardData.down_check_interval_seconds}s`;
    renderSummary(dashboardData.summary);
    renderMonitorsList();

    if (currentView === "detail" && selectedTargetId !== null) {
      const entry = dashboardData.monitors.find((m) => m.target.id === selectedTargetId);
      if (entry) {
        populateDetailFields(entry);
      } else {
        setView("monitors");
      }
    }
  } catch (err) {
    if (err.status === 401) {
      showAuthScreen();
      return;
    }
    monitorsListEl.innerHTML = "";
    const el = document.createElement("div");
    el.className = "empty-state text-down";
    el.textContent = `Could not load dashboard: ${err.message}`;
    monitorsListEl.appendChild(el);
  } finally {
    refreshBtn.classList.remove("spinning");
  }
}

function openAddDialog() {
  addForm.reset();
  addError.hidden = true;
  updateAddAlertHint();
  addDialog.showModal();
  addName.focus();
}

function openEditDialog(target) {
  editingTarget = target;
  editName.value = target.name;
  const intervalValue = String(target.check_interval_seconds || 300);
  if (![...editInterval.options].some((opt) => opt.value === intervalValue)) {
    const customOpt = document.createElement("option");
    customOpt.value = intervalValue;
    customOpt.textContent = `Custom (${formatInterval(Number(intervalValue))})`;
    editInterval.appendChild(customOpt);
  }
  editInterval.value = intervalValue;
  editEmail.value = target.alert_email || "";
  editTelegram.value = target.telegram_chat_id || "";
  editActive.checked = target.is_active;
  editError.hidden = true;
  editDialog.showModal();
  editName.focus();
}

// Event bindings
document.getElementById("mobile-menu-btn").addEventListener("click", () => setMobileSidebar(true));
sidebarBackdrop.addEventListener("click", () => setMobileSidebar(false));

document.getElementById("nav-monitors").addEventListener("click", () => setView("monitors"));
document.getElementById("nav-incidents").addEventListener("click", () => {
  setView("incidents");
  loadIncidents();
});
document.getElementById("back-to-list-btn").addEventListener("click", () => setView("monitors"));
document.getElementById("refresh-incidents-btn").addEventListener("click", loadIncidents);

refreshBtn.addEventListener("click", () => {
  checkDbHealth();
  loadDashboard();
  if (currentView === "detail" && selectedTargetId !== null) openDetail(selectedTargetId);
  if (currentView === "incidents") loadIncidents();
});

searchInput.addEventListener("input", renderMonitorsList);

document.querySelectorAll("[data-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentFilter = btn.dataset.filter;
    document.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b === btn));
    renderMonitorsList();
  });
});

document.querySelectorAll("[data-log-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentLogFilter = btn.dataset.logFilter;
    document.querySelectorAll("[data-log-filter]").forEach((b) => b.classList.toggle("active", b === btn));
    renderDetailLogTable();
  });
});

// Detail actions
detailCheckBtn.addEventListener("click", async () => {
  if (selectedTargetId === null) return;
  detailCheckBtn.disabled = true;
  detailCheckBtn.textContent = "Checking…";
  try {
    const res = await apiFetch(`/targets/${selectedTargetId}/check`, { method: "POST" });
    showToast(
      res.is_up
        ? `Check succeeded (${res.status_code}, ${res.response_time_ms}ms)`
        : `Check failed (${res.error || res.status_code})`,
      !res.is_up
    );
    await loadDashboard();
    await openDetail(selectedTargetId);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    detailCheckBtn.disabled = false;
    detailCheckBtn.textContent = "Check Now";
  }
});

detailTestAlertBtn.addEventListener("click", async () => {
  if (selectedTargetId === null) return;
  detailTestAlertBtn.disabled = true;
  detailTestAlertBtn.textContent = "Sending…";
  try {
    const res = await apiFetch(`/targets/${selectedTargetId}/test-alert`, { method: "POST" });
    const summary = Object.entries(res.results)
      .filter(([, s]) => s !== "skipped")
      .map(([ch, s]) => `${ch}: ${s}`)
      .join(", ");
    const hasIssue = Object.values(res.results).some(
      (s) => s === "not_configured" || s.startsWith("error:")
    );
    showToast(`Test alert — ${summary}`, hasIssue);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    detailTestAlertBtn.disabled = false;
    detailTestAlertBtn.textContent = "Test Notification";
  }
});

detailToggleBtn.addEventListener("click", async () => {
  const entry = dashboardData?.monitors.find((m) => m.target.id === selectedTargetId);
  if (!entry) return;
  detailToggleBtn.disabled = true;
  try {
    await apiFetch(`/targets/${entry.target.id}`, {
      method: "PATCH",
      body: JSON.stringify({ is_active: !entry.target.is_active }),
    });
    showToast(`${entry.target.name} ${entry.target.is_active ? "paused" : "resumed"}`);
    await loadDashboard();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    detailToggleBtn.disabled = false;
  }
});

const openSelectedEdit = () => {
  const entry = dashboardData?.monitors.find((m) => m.target.id === selectedTargetId);
  if (entry) openEditDialog(entry.target);
};
detailEditBtn.addEventListener("click", openSelectedEdit);
document.getElementById("side-edit-alerts-btn").addEventListener("click", openSelectedEdit);

detailDeleteBtn.addEventListener("click", async () => {
  if (selectedTargetId === null) return;
  if (!detailDeleteBtn.classList.contains("confirming")) {
    detailDeleteBtn.classList.add("confirming");
    detailDeleteBtn.textContent = "Confirm Delete?";
    clearTimeout(deleteConfirmTimer);
    deleteConfirmTimer = setTimeout(() => {
      detailDeleteBtn.classList.remove("confirming");
      detailDeleteBtn.textContent = "Delete";
    }, 3500);
    return;
  }

  clearTimeout(deleteConfirmTimer);
  detailDeleteBtn.disabled = true;
  try {
    await apiFetch(`/targets/${selectedTargetId}`, { method: "DELETE" });
    showToast("Monitor deleted");
    selectedTargetId = null;
    setView("monitors");
    await loadDashboard();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    detailDeleteBtn.disabled = false;
  }
});

// Modal wiring
document.getElementById("open-add-btn").addEventListener("click", openAddDialog);
document.getElementById("close-add-btn").addEventListener("click", () => addDialog.close());
document.getElementById("cancel-add-btn").addEventListener("click", () => addDialog.close());
document.getElementById("close-edit-btn").addEventListener("click", () => editDialog.close());
document.getElementById("cancel-edit-btn").addEventListener("click", () => editDialog.close());

addForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  addError.hidden = true;
  const name = addName.value.trim();
  const url = addUrl.value.trim();
  if (!name || !url) {
    addError.textContent = "Enter both a friendly name and a valid http(s) URL.";
    addError.hidden = false;
    return;
  }

  submitAddBtn.disabled = true;
  submitAddBtn.textContent = "Creating…";
  try {
    const created = await apiFetch("/targets", {
      method: "POST",
      body: JSON.stringify({
        name,
        url,
        check_interval_seconds: Number(addInterval.value) || 300,
        alert_email: addEmail.value.trim() || null,
        telegram_chat_id: addTelegram.value.trim() || null,
      }),
    });
    addDialog.close();
    showToast(`Added ${created.name} — running first check…`);
    await loadDashboard();
    try {
      await apiFetch(`/targets/${created.id}/check`, { method: "POST" });
      await loadDashboard();
    } catch {
      // Non-blocking initial check.
    }
  } catch (err) {
    addError.textContent = err.message;
    addError.hidden = false;
  } finally {
    submitAddBtn.disabled = false;
    submitAddBtn.textContent = "Create Monitor";
  }
});

editForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!editingTarget) return;
  editError.hidden = true;
  const name = editName.value.trim();
  if (!name) {
    editError.textContent = "Monitor name cannot be empty.";
    editError.hidden = false;
    return;
  }

  submitEditBtn.disabled = true;
  submitEditBtn.textContent = "Saving…";
  try {
    await apiFetch(`/targets/${editingTarget.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        name,
        check_interval_seconds: Number(editInterval.value) || 300,
        alert_email: editEmail.value.trim() || null,
        telegram_chat_id: editTelegram.value.trim() || null,
        is_active: editActive.checked,
      }),
    });
    editDialog.close();
    showToast(`Updated ${name}`);
    await loadDashboard();
  } catch (err) {
    editError.textContent = err.message;
    editError.hidden = false;
  } finally {
    submitEditBtn.disabled = false;
    submitEditBtn.textContent = "Save Changes";
  }
});

// Auth bindings
[authEmail, authPassword].forEach((input) => {
  const unlock = () => input.removeAttribute("readonly");
  input.addEventListener("focus", unlock);
  input.addEventListener("pointerdown", unlock);
});

window.addEventListener("pageshow", () => {
  if (!authScreen.hidden) clearAuthFields();
});

googleAuthBtn.addEventListener("click", () => {
  authError.hidden = true;
  if (!googleAuthEnabled) {
    authError.textContent =
      "Google Sign-In is not configured on this server yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env (or sign in with email below).";
    authError.hidden = false;
    return;
  }
  window.location.href = "/api/auth/google/login";
});

document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    clearAuthFields();
    setAuthMode(btn.dataset.authMode);
  });
});
authSwitchBtn.addEventListener("click", () => {
  clearAuthFields();
  setAuthMode(authMode === "login" ? "register" : "login");
});

authForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  authError.hidden = true;
  authFirstUrl.classList.remove("input-error");

  const email = authEmail.value.trim();
  const password = authPassword.value;
  const rawFirstUrl = authMode === "register" ? authFirstUrl.value.trim() : "";

  if (!email || !password) {
    authError.textContent = "Enter both your email address and password.";
    authError.hidden = false;
    return;
  }

  if (rawFirstUrl) {
    try {
      const parsed = new URL(rawFirstUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Invalid protocol");
      }
    } catch {
      authFirstUrl.classList.add("input-error");
      authError.textContent = "Please enter a full http:// or https:// website URL (or leave it blank).";
      authError.hidden = false;
      return;
    }
  }

  authSubmit.disabled = true;
  authSubmit.textContent = authMode === "login" ? "Signing in…" : "Creating account…";
  try {
    const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/register";
    const data = await apiFetch(endpoint, {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    authForm.reset();
    if (window.location.pathname === "/login" || window.location.pathname === "/signup") {
      window.history.replaceState({}, "", "/app");
    }
    showAppShell(data.user);
    checkDbHealth();
    loadNotificationStatus();

    // If the user provided a first URL during onboarding, create & check it right away!
    if (rawFirstUrl) {
      try {
        const created = await apiFetch("/targets", {
          method: "POST",
          body: JSON.stringify({
            name: deriveFriendlyName(rawFirstUrl),
            url: rawFirstUrl,
            check_interval_seconds: 300,
          }),
        });
        showToast(`Account created & monitoring ${created.name}!`);
        await loadDashboard();
        try {
          await apiFetch(`/targets/${created.id}/check`, { method: "POST" });
          await loadDashboard();
        } catch {
          // Non-blocking initial check.
        }
      } catch (targetErr) {
        showToast(`Account created! Couldn't add initial URL: ${targetErr.message}`, true);
        await loadDashboard();
      }
    } else {
      showToast(`Signed in as ${data.user.email}`);
      await loadDashboard();
    }
  } catch (err) {
    authError.textContent = err.message;
    authError.hidden = false;
  } finally {
    authSubmit.disabled = false;
    authSubmit.textContent = authMode === "login" ? "Log in with email" : "Create free account";
  }
});

document.getElementById("logout-btn").addEventListener("click", async () => {
  try {
    await apiFetch("/api/auth/logout", { method: "POST" });
  } catch {
    // Ignore errors while clearing local state.
  }
  selectedTargetId = null;
  setView("monitors");
  showAuthScreen();
  showToast("Signed out");
});

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  if (!currentUser) return;
  if (e.target.matches("input, textarea, select")) return;
  if (addDialog.open || editDialog.open) return;
  if (e.key === "/") {
    e.preventDefault();
    setView("monitors");
    searchInput.focus();
  } else if (e.key.toLowerCase() === "n") {
    e.preventDefault();
    openAddDialog();
  }
});

// Boot
async function loadAuthProviders() {
  try {
    const providers = await apiFetch("/api/auth/providers");
    googleAuthEnabled = Boolean(providers.google_enabled);
  } catch {
    googleAuthEnabled = false;
  }
}

async function init() {
  const params = new URLSearchParams(window.location.search);
  const path = window.location.pathname;
  if (path === "/signup" || params.get("mode") === "register") {
    authMode = "register";
  } else {
    authMode = "login";
  }

  loadAuthProviders();

  // Instant stale-while-revalidate paint from sessionStorage when returning to /app.
  let paintedFromCache = false;
  try {
    const cachedUser = sessionStorage.getItem("pw_cached_user");
    const cachedDash = sessionStorage.getItem("pw_cached_dashboard");
    if (cachedUser && cachedDash && path === "/app") {
      showAppShell(JSON.parse(cachedUser));
      dashboardData = JSON.parse(cachedDash);
      sidebarIntervalEl.textContent = `Up: per monitor • Down: ${dashboardData.down_check_interval_seconds}s`;
      renderSummary(dashboardData.summary);
      renderMonitorsList();
      paintedFromCache = true;
    }
  } catch {
    paintedFromCache = false;
  }

  try {
    const me = await apiFetch("/api/auth/me");
    if (path === "/login" || path === "/signup") {
      window.history.replaceState({}, "", "/app");
    }
    showAppShell(me);
    checkDbHealth();
    loadNotificationStatus();
    await loadDashboard();
    const monitorParam = params.get("monitor");
    if (monitorParam && /^\d+$/.test(monitorParam)) {
      openDetail(Number(monitorParam));
    }
  } catch {
    if (paintedFromCache || path === "/app" || path === "/login" || path === "/signup") {
      showAuthScreen();
    }
    const authErrParam = params.get("auth_error");
    if (authErrParam) {
      authError.textContent = authErrParam;
      authError.hidden = false;
    }
  }

  setInterval(() => {
    if (!currentUser) return;
    checkDbHealth();
    loadDashboard();
    if (currentView === "incidents") loadIncidents();
  }, AUTO_REFRESH_MS);
}

// Subtle cursor-tracking spotlight on KPI & side cards
document.querySelectorAll(".kpi-card, .side-card").forEach((card) => {
  card.addEventListener(
    "pointermove",
    (e) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
      card.style.setProperty("--my", `${e.clientY - rect.top}px`);
    },
    { passive: true }
  );
});

init();

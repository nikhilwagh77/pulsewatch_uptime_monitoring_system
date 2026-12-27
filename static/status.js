const CHECKS_TO_SHOW = 30;

const banner = document.getElementById("status-banner");
const bannerOrb = document.getElementById("banner-orb");
const bannerTitle = document.getElementById("banner-title");
const bannerSub = document.getElementById("banner-sub");
const servicesEl = document.getElementById("status-services");
const updatedEl = document.getElementById("status-updated");
const intervalEl = document.getElementById("status-interval");
const stTotalEl = document.getElementById("st-total");
const stUpEl = document.getElementById("st-up");
const stDownEl = document.getElementById("st-down");
const stUptimeEl = document.getElementById("st-uptime");

function orbIcon(kind) {
  if (kind === "up") {
    return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  }
  if (kind === "down") {
    return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/><circle cx="12" cy="12" r="9"/></svg>';
  }
  return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="7"/></svg>';
}

function makeSparkline(checks) {
  const wrap = document.createElement("div");
  wrap.className = "spark-bars wide";
  const ordered = [...checks].slice(0, CHECKS_TO_SHOW).reverse();
  const pad = Math.max(0, CHECKS_TO_SHOW - ordered.length);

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
    bar.title = `${c.is_up ? "Operational" : "Down"} • ${code} • ${ms} • ${new Date(c.checked_at).toLocaleString()}`;
    wrap.appendChild(bar);
  }
  return wrap;
}

async function loadStatus() {
  try {
    const res = await fetch(`/api/status?checks_limit=${CHECKS_TO_SHOW}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const s = data.summary;

    intervalEl.textContent = `Adaptive schedule • down retry: ${data.down_check_interval_seconds}s`;
    updatedEl.innerHTML = `<span class="live-dot-inline" aria-hidden="true"></span>Updated ${new Date().toLocaleTimeString()} • every 30s`;

    stTotalEl.textContent = String(s.total_monitors);
    stUpEl.textContent = String(s.up_monitors);
    stDownEl.textContent = String(s.down_monitors);
    stUptimeEl.textContent = s.overall_uptime_percent !== null ? `${s.overall_uptime_percent.toFixed(1)}%` : "—";
    stUptimeEl.className = s.overall_uptime_percent !== null && s.overall_uptime_percent < 99 ? "text-down" : "text-up";

    if (s.total_monitors === 0) {
      banner.className = "status-banner";
      bannerOrb.className = "status-orb pending";
      bannerOrb.innerHTML = orbIcon("pending");
      bannerTitle.textContent = "No services configured yet";
      bannerSub.textContent = "Add monitors from the dashboard to publish live uptime status.";
    } else if (s.down_monitors > 0) {
      banner.className = "status-banner degraded";
      bannerOrb.className = "status-orb down";
      bannerOrb.innerHTML = orbIcon("down");
      bannerTitle.textContent = s.down_monitors === s.up_monitors + s.down_monitors
        ? "Major Service Outage"
        : `${s.down_monitors} Service(s) Experiencing Issues`;
      bannerSub.textContent = `${s.up_monitors} operational, ${s.down_monitors} down.`;
    } else {
      banner.className = "status-banner operational";
      bannerOrb.className = "status-orb up";
      bannerOrb.innerHTML = orbIcon("up");
      bannerTitle.textContent = "All Systems Operational";
      bannerSub.textContent = s.overall_uptime_percent !== null
        ? `Overall uptime ${s.overall_uptime_percent.toFixed(2)}% across ${s.total_monitors} service(s).`
        : `Monitoring ${s.total_monitors} service(s).`;
    }

    servicesEl.innerHTML = "";
    if (data.monitors.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "No monitored services yet.";
      servicesEl.appendChild(empty);
      return;
    }

    for (const { target, stats, recent_checks } of data.monitors) {
      const card = document.createElement("div");
      card.className = "status-service-card";

      const head = document.createElement("div");
      head.className = "status-service-head";

      const left = document.createElement("div");
      left.style.display = "flex";
      left.style.alignItems = "center";
      left.style.gap = "10px";

      const name = document.createElement("strong");
      name.textContent = target.name;
      name.style.fontSize = "0.96rem";

      const url = document.createElement("span");
      url.className = "mono muted";
      url.style.fontSize = "0.78rem";
      url.textContent = target.url;
      left.append(name, url);

      let label = "Pending";
      let cls = "pending";
      if (!target.is_active) {
        label = "Paused";
        cls = "paused";
      } else if (stats.last_is_up === true) {
        label = "Operational";
        cls = "up";
      } else if (stats.last_is_up === false) {
        label = "Down";
        cls = "down";
      }

      const pill = document.createElement("span");
      pill.className = `status-pill ${cls}`;
      pill.textContent = label;

      head.append(left, pill);

      const meta = document.createElement("div");
      meta.className = "status-service-meta";
      const leftMeta = document.createElement("span");
      leftMeta.textContent = `Last ${CHECKS_TO_SHOW} checks`;
      const rightMeta = document.createElement("span");
      rightMeta.className = "mono";
      const uptimeTxt = stats.uptime_percent !== null ? `${stats.uptime_percent.toFixed(2)}% uptime` : "No checks yet";
      const latTxt = stats.avg_response_time_ms !== null ? ` • ${Math.round(stats.avg_response_time_ms)}ms avg` : "";
      rightMeta.textContent = `${uptimeTxt}${latTxt}`;
      meta.append(leftMeta, rightMeta);

      card.append(head, makeSparkline(recent_checks), meta);
      servicesEl.appendChild(card);
    }
  } catch (err) {
    banner.className = "status-banner degraded";
    bannerOrb.className = "status-orb down";
    bannerOrb.innerHTML = orbIcon("down");
    bannerTitle.textContent = "Unable to load status";
    bannerSub.textContent = err.message;
  }
}

loadStatus();
setInterval(loadStatus, 30000);

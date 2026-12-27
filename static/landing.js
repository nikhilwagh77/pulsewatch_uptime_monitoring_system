const toastEl = document.getElementById("toast");
let toastTimer = null;

function showToast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle("error", isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 2600);
}

function initApiSnippets() {
  const origin = window.location.origin;
  document.getElementById("code-post").textContent =
`curl -X POST ${origin}/targets \\
  -H "Authorization: Bearer YOUR_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Docs","url":"https://example.com"}'`;

  document.getElementById("code-dash").textContent =
`curl ${origin}/api/status`;

  document.getElementById("code-check").textContent =
`curl -X POST ${origin}/api/auth/login \\
  -H "Content-Type: application/json" \\
  -d '{"email":"you@example.com","password":"..."}'`;

  document.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = document.getElementById(btn.dataset.copyTarget);
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent);
        btn.textContent = "Copied!";
        setTimeout(() => (btn.textContent = "Copy"), 1500);
      } catch {
        showToast("Copy failed—select text manually", true);
      }
    });
  });
}

function initFaqAccordion() {
  const items = document.querySelectorAll(".faq-item");
  items.forEach((item) => {
    item.addEventListener("toggle", () => {
      if (!item.open) return;
      items.forEach((other) => {
        if (other !== item && other.open) other.open = false;
      });
    });
  });
}

function initScrollReveals() {
  const elements = document.querySelectorAll(".reveal");
  if (!elements.length) return;
  if (!("IntersectionObserver" in window)) {
    elements.forEach((el) => el.classList.add("in-view"));
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("in-view");
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
  );
  elements.forEach((el) => observer.observe(el));
}

function initScrollProgressAndTilt() {
  const bar = document.getElementById("scroll-progress");
  const frame = document.querySelector(".showcase-frame-outer");
  let ticking = false;

  function update() {
    const scrollTop = window.scrollY || 0;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    if (bar) {
      bar.style.width = `${Math.min(100, (scrollTop / maxScroll) * 100)}%`;
    }
    if (frame) {
      frame.classList.toggle("flat", scrollTop > 120);
    }
    ticking = false;
  }

  window.addEventListener(
    "scroll",
    () => {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(update);
      }
    },
    { passive: true }
  );
  update();
}

function initCardSpotlights() {
  document.querySelectorAll(".bento-card, .how-card, .api-card").forEach((card) => {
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
}

function animateNumber(el, targetValue, suffix = "%", duration = 420) {
  const currentText = el.textContent.replace(/[^0-9.]/g, "");
  const startValue = parseFloat(currentText);
  if (Number.isNaN(startValue)) {
    el.textContent = `${targetValue.toFixed(2)}${suffix}`;
    return;
  }
  const startTime = performance.now();
  function frame(now) {
    const progress = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    const value = startValue + (targetValue - startValue) * eased;
    el.textContent = `${value.toFixed(2)}${suffix}`;
    if (progress < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function initInteractiveDemo() {
  const barsWrap = document.getElementById("demo-bars");
  if (!barsWrap) return;

  const totalBars = 22;
  for (let i = 0; i < totalBars; i++) {
    const bar = document.createElement("span");
    bar.style.animationDelay = `${(i * 0.08).toFixed(2)}s`;
    barsWrap.appendChild(bar);
  }
  const bars = [...barsWrap.querySelectorAll("span")];

  const states = {
    up: {
      badge: ["Live Demo", "up"],
      orbDown: false,
      status: ["Up", "text-up", "Responding normally"],
      last: ["18s ago", "Scheduled every 5m"],
      pct: [99.98, "text-up", "0 active incidents"],
      sched: "Every 5 min",
      latency: ["Avg 124 ms", "text-up"],
      lineColor: "#34d399",
      stop1: "#34d399",
      stop2: "#38bdf8",
      linePath: "M 0,88 45,76 90,82 135,64 180,72 225,58 270,68 315,52 360,62 405,46 450,56 495,48 540,54",
      areaPath: "M 0,130 L 0,88 45,76 90,82 135,64 180,72 225,58 270,68 315,52 360,62 405,46 450,56 495,48 540,54 540,130 Z",
      downIndices: [],
      toastDown: false,
      toastTitle: ["✓ All systems healthy", "text-up"],
      toastBody: 'Zero spam while your site stays online. Try "Simulate Outage" above to see instant alerts.',
    },
    down: {
      badge: ["Outage", "down"],
      orbDown: true,
      status: ["Down", "text-down", "HTTP 502 Bad Gateway"],
      last: ["Just now", "Retrying every 60s"],
      pct: [86.36, "text-down", "1 active incident"],
      sched: "Every 60s (fast retry)",
      latency: ["Timeout >10s", "text-down"],
      lineColor: "#fb7185",
      stop1: "#fb7185",
      stop2: "#f43f5e",
      linePath: "M 0,82 45,76 90,80 135,68 180,74 225,66 270,58 315,24 360,18 405,16 450,15 495,16 540,14",
      areaPath: "M 0,130 L 0,82 45,76 90,80 135,68 180,74 225,66 270,58 315,24 360,18 405,16 450,15 495,16 540,14 540,130 Z",
      downIndices: [19, 20, 21],
      toastDown: true,
      toastTitle: ["🔴 Alert sent (Email & Telegram)", "text-down"],
      toastBody: "Bad gateway (502). Your web server could not reach the app behind it.",
    },
    recovered: {
      badge: ["Recovered", "up"],
      orbDown: false,
      status: ["Up", "text-up", "Back online • HTTP 200"],
      last: ["4s ago", "Returned to 5m schedule"],
      pct: [90.91, "text-up", "Down for 3m 12s"],
      sched: "Every 5 min",
      latency: ["Avg 132 ms", "text-up"],
      lineColor: "#38bdf8",
      stop1: "#38bdf8",
      stop2: "#34d399",
      linePath: "M 0,84 45,78 90,80 135,66 180,22 225,18 270,22 315,74 360,64 405,60 450,58 495,55 540,56",
      areaPath: "M 0,130 L 0,84 45,78 90,80 135,66 180,22 225,18 270,22 315,74 360,64 405,60 450,58 495,55 540,56 540,130 Z",
      downIndices: [15, 16, 17],
      toastDown: false,
      toastTitle: ["🟢 Recovery sent", "text-up"],
      toastBody: "Back online after 3m 12s of downtime. Monitoring returned to every 5m.",
    },
  };

  function applyDemo(key) {
    const s = states[key];
    if (!s) return;

    document.querySelectorAll("[data-demo]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.demo === key);
    });

    const badge = document.getElementById("demo-badge");
    badge.textContent = s.badge[0];
    badge.className = `status-pill ${s.badge[1]}`;

    const orb = document.getElementById("demo-orb");
    orb.classList.toggle("down", s.orbDown);

    const statusVal = document.getElementById("demo-status-val");
    statusVal.textContent = s.status[0];
    statusVal.className = `preview-card-val ${s.status[1]}`;
    document.getElementById("demo-status-sub").textContent = s.status[2];

    document.getElementById("demo-last-val").textContent = s.last[0];
    document.getElementById("demo-last-sub").textContent = s.last[1];

    const pctEl = document.getElementById("demo-pct");
    animateNumber(pctEl, s.pct[0], "%");
    pctEl.className = `mono ${s.pct[1]}`;
    document.getElementById("demo-bars-sub").textContent = s.pct[2];
    document.getElementById("demo-sched-val").textContent = s.sched;

    const latEl = document.getElementById("demo-latency-tag");
    latEl.textContent = s.latency[0];
    latEl.className = `mono ${s.latency[1]}`;

    const line = document.getElementById("demo-line");
    const area = document.getElementById("demo-area");
    const beacon = document.getElementById("demo-beacon");
    const beaconMotion = document.getElementById("demo-beacon-motion");
    document.getElementById("demo-stop-1").setAttribute("stop-color", s.stop1);
    document.getElementById("demo-stop-2").setAttribute("stop-color", s.stop2);
    line.setAttribute("stroke", s.lineColor);
    line.setAttribute("d", s.linePath);
    area.setAttribute("d", s.areaPath);
    if (beacon && beaconMotion) {
      beacon.setAttribute("fill", s.lineColor);
      beaconMotion.setAttribute("path", s.linePath);
      if (typeof beaconMotion.beginElement === "function") {
        beaconMotion.beginElement();
      }
    }

    // Replay stroke draw animation cleanly on switch
    line.classList.remove("preview-line-anim");
    void line.offsetWidth;
    line.classList.add("preview-line-anim");

    bars.forEach((b, idx) => {
      b.classList.toggle("is-down", s.downIndices.includes(idx));
    });

    const toast = document.getElementById("demo-toast");
    toast.classList.toggle("down", s.toastDown);
    const tTitle = document.getElementById("demo-toast-title");
    tTitle.textContent = s.toastTitle[0];
    tTitle.className = s.toastTitle[1];
    document.getElementById("demo-toast-body").textContent = s.toastBody;
  }

  document.querySelectorAll("[data-demo]").forEach((btn) => {
    btn.addEventListener("click", () => applyDemo(btn.dataset.demo));
  });

  applyDemo("up");
}

function applySignedInState(isSignedIn) {
  try {
    if (isSignedIn) localStorage.setItem("pw_signed_in", "1");
    else localStorage.removeItem("pw_signed_in");
  } catch {}

  document.documentElement.dataset.authHint = isSignedIn ? "in" : "";
  document.getElementById("nav-guest-actions").hidden = isSignedIn;
  document.getElementById("nav-user-actions").hidden = !isSignedIn;

  const heroCta = document.getElementById("hero-primary-cta");
  if (isSignedIn) {
    heroCta.href = "/app";
    heroCta.textContent = "Open your dashboard";
  } else {
    heroCta.href = "/signup";
    heroCta.textContent = "Start monitoring free";
  }
}

async function syncSignedInNav() {
  try {
    if (localStorage.getItem("pw_signed_in") === "1") {
      applySignedInState(true);
    }
  } catch {}

  try {
    const res = await fetch("/api/auth/me", { credentials: "same-origin" });
    applySignedInState(res.ok);
  } catch {
    // Keep existing UI hint if transient network failure occurs.
  }
}

initApiSnippets();
initFaqAccordion();
initScrollReveals();
initScrollProgressAndTilt();
initCardSpotlights();
initInteractiveDemo();
syncSignedInNav();

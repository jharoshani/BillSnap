export function prefersReducedMotion() {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("billsnap_theme", theme);
  document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
    button.textContent = theme === "dark" ? "☀" : "☾";
    button.setAttribute("aria-label", theme === "dark" ? "Switch to light theme" : "Switch to dark theme");
  });
}

export function initTheme() {
  const saved = localStorage.getItem("billsnap_theme");
  const theme = saved === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;

  document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
    button.textContent = theme === "dark" ? "☀" : "☾";
    button.setAttribute("aria-label", theme === "dark" ? "Switch to light theme" : "Switch to dark theme");
  });
}

export function toggleTheme(event) {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  const trigger = event?.currentTarget;

  if (trigger) {
    trigger.classList.remove("is-rotating");
    void trigger.offsetWidth;
    trigger.classList.add("is-rotating");
    window.setTimeout(() => trigger.classList.remove("is-rotating"), 420);
  }

  if (!document.startViewTransition || prefersReducedMotion()) {
    applyTheme(next);
    return;
  }

  const rect = trigger?.getBoundingClientRect();
  const x = rect ? rect.left + rect.width / 2 : window.innerWidth - 36;
  const y = rect ? rect.top + rect.height / 2 : 36;
  const endRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y)
  );

  const root = document.documentElement;
  root.classList.add("theme-transitioning");

  const transition = document.startViewTransition(() => {
    applyTheme(next);
  });

  transition.ready
    .then(() => {
      root.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${endRadius}px at ${x}px ${y}px)`
          ]
        },
        {
          duration: 460,
          easing: "cubic-bezier(0.16, 1, 0.3, 1)",
          pseudoElement: "::view-transition-new(root)"
        }
      );
    })
    .catch(() => {});

  transition.finished.finally(() => {
    root.classList.remove("theme-transitioning");
  });
}

export function formatRupees(amount) {
  return `₹${Number(amount || 0).toLocaleString("en-IN")}`;
}

export function formatDate(timestamp) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function showToast(message, type = "success") {
  let region = document.querySelector(".toast-region");
  if (!region) {
    region = document.createElement("div");
    region.className = "toast-region";
    region.setAttribute("aria-live", "polite");
    document.body.appendChild(region);
  }
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  region.appendChild(toast);

  window.setTimeout(() => {
    toast.classList.add("leaving");
    window.setTimeout(() => toast.remove(), 220);
  }, 3000);
}

const numberFrames = new WeakMap();

export function animateNumber(element, from, to, format, duration = 420) {
  if (!element) return;
  const previous = numberFrames.get(element);
  if (previous) cancelAnimationFrame(previous);

  if (prefersReducedMotion() || from === to) {
    element.textContent = format(to);
    return;
  }

  const start = performance.now();
  function tick(now) {
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - progress, 4);
    const current = Math.round(from + (to - from) * eased);
    element.textContent = format(current);
    if (progress < 1) {
      numberFrames.set(element, requestAnimationFrame(tick));
    } else {
      numberFrames.delete(element);
    }
  }
  numberFrames.set(element, requestAnimationFrame(tick));
}

export function initPointerGlow() {
  if (prefersReducedMotion() || window.matchMedia?.("(pointer: coarse)").matches) return;
  let rafId = null;
  let lastEvent = null;

  document.addEventListener(
    "pointermove",
    (event) => {
      const target = event.target.closest?.(".bill-card, .quick-panel, .auth-card");
      if (!target) return;
      lastEvent = { target, x: event.clientX, y: event.clientY };
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        if (lastEvent) {
          const rect = lastEvent.target.getBoundingClientRect();
          lastEvent.target.style.setProperty("--mx", `${lastEvent.x - rect.left}px`);
          lastEvent.target.style.setProperty("--my", `${lastEvent.y - rect.top}px`);
        }
        rafId = null;
      });
    },
    { passive: true }
  );
}

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

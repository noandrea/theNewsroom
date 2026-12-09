/**
 * Data loader, color palettes, and formatting helpers.
 * Supports overriding the data base URL via `?data=https://...` or `window.NEWSROOM_DATA_URL`.
 */

export function getDataBaseUrl() {
  const params = new URLSearchParams(window.location.search);
  const override = params.get("data") || window.NEWSROOM_DATA_URL;
  if (override) {
    return override.replace(/\/+$/, "");
  }
  return "./data";
}

async function fetchJson(url, cacheMode = "no-cache") {
  const res = await fetch(url, { cache: cacheMode });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url} (HTTP ${res.status})`);
  }
  return res.json();
}

export async function loadAllData({ bustCache = false } = {}) {
  const base = getDataBaseUrl();
  const mode = bustCache ? "reload" : "no-cache";
  const [summary, headlines, timeline, network, sources] = await Promise.all([
    fetchJson(`${base}/summary.json`, mode),
    fetchJson(`${base}/headlines.json`, mode),
    fetchJson(`${base}/timeline.json`, mode),
    fetchJson(`${base}/network.json`, mode),
    fetchJson(`${base}/sources.json`, mode),
  ]);
  return { summary, headlines, timeline, network, sources };
}

export async function checkRemoteVersion() {
  const base = getDataBaseUrl();
  try {
    return await fetchJson(`${base}/version.json`, "no-store");
  } catch {
    const summary = await fetchJson(`${base}/summary.json`, "no-store");
    return { updated_at: summary.updated_at, reference_day: summary.reference_day };
  }
}

const archiveCache = new Map();

export function clearArchiveCache() {
  archiveCache.clear();
}

export async function loadArchiveDay(dayStr) {
  if (archiveCache.has(dayStr)) {
    return archiveCache.get(dayStr);
  }
  const base = getDataBaseUrl();
  const snapshot = await fetchJson(`${base}/archive/${encodeURIComponent(dayStr)}.json`);
  archiveCache.set(dayStr, snapshot);
  return snapshot;
}

export function formatDayLabel(dayStr) {
  if (!dayStr) return "—";
  const dt = new Date(`${dayStr}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return dayStr;
  return dt.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatShortDay(dayStr) {
  if (!dayStr) return "";
  const dt = new Date(`${dayStr}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return dayStr;
  return dt.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function getLensMeta(data, mediaLens) {
  if (!mediaLens || mediaLens === "ALL") {
    return { key: "ALL", label: "All Global", regions: null };
  }
  const persp = data.summary?.perspectives?.[mediaLens];
  if (!persp) {
    return { key: "ALL", label: "All Global", regions: null };
  }
  return {
    key: mediaLens,
    label: persp.label || mediaLens,
    regions: new Set(persp.regions || []),
  };
}

export function getActiveRankings(data, windowKey, mediaLens) {
  if (mediaLens && mediaLens !== "ALL") {
    const persp = data.summary?.perspectives?.[mediaLens];
    if (persp) {
      const wKey = windowKey === "1d" ? "1d" : "7d";
      return persp[wKey] || [];
    }
  }
  return data.summary?.rankings?.[windowKey] || [];
}

export const CONTINENT_COLORS = {
  EU: "#38bdf8",
  AS: "#fb923c",
  NA: "#a78bfa",
  SA: "#34d399",
  AF: "#facc15",
  OC: "#f472b6",
  AN: "#94a3b8",
  UN: "#94a3b8",
};

export function rainbowColor(index, total) {
  const ratio = total > 1 ? index / (total - 1) : 0;
  // Vibrant violet -> sky -> teal -> amber spectrum honoring original Rainbow News
  const hue = Math.round(285 - ratio * 235);
  return `hsl(${hue}, 82%, 58%)`;
}

export function countryColor(country, index, total, byContinent = false) {
  if (byContinent) {
    return CONTINENT_COLORS[country.continent_code] || CONTINENT_COLORS.UN;
  }
  return rainbowColor(index, total);
}

export function formatRelativeTime(isoString) {
  if (!isoString) return "";
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return isoString;
  const diffSec = Math.round((Date.now() - dt.getTime()) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 14) return `${days}d ago`;
  return dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatUpdated(isoString) {
  if (!isoString) return "—";
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return isoString;
  return dt.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function showTooltip(html, event) {
  const el = document.getElementById("viz-tooltip");
  if (!el) return;
  el.innerHTML = html;
  el.classList.remove("hidden");
  const pad = 14;
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  const rect = el.getBoundingClientRect();
  if (x + rect.width > window.innerWidth - 10) {
    x = event.clientX - rect.width - pad;
  }
  if (y + rect.height > window.innerHeight - 10) {
    y = event.clientY - rect.height - pad;
  }
  el.style.left = `${Math.max(8, x)}px`;
  el.style.top = `${Math.max(8, y)}px`;
}

export function hideTooltip() {
  const el = document.getElementById("viz-tooltip");
  if (el) el.classList.add("hidden");
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

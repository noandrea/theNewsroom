import {
  checkRemoteVersion,
  clearArchiveCache,
  formatDayLabel,
  formatShortDay,
  formatUpdated,
  getActiveRankings,
  getLensMeta,
  hideTooltip,
  loadAllData,
  loadArchiveDay,
  showTooltip,
} from "./data.js?v=2026.12";
import { renderNetwork } from "./views/network.js?v=2026.10";
import { renderSources } from "./views/sources.js?v=2026.4";
import { renderSpotlight } from "./views/spotlight.js?v=2026.8";
import { renderTimeline } from "./views/timeline.js?v=2026.4";
import { renderWorldMap } from "./views/worldmap.js?v=2026.4";

const state = {
  liveData: null,
  data: null,
  availableDays: [],
  selectedDay: null, // null => live (latest)
  activeSnapshot: null,
  extraWindowHeadlines: null, // optional backfill when a country has 0 stories on selectedDay in 7d/30d mode
  activeView: "spotlight",
  windowKey: "7d",
  continent: "ALL",
  mediaLens: "ALL",
  selectedCountry: null,
  colorByContinent: false,
  searchQuery: "",
  intlOnly: false,
  groupStories: true,
  timelineMode: "stream",
  playTimer: null,
  loadToken: 0,
  lastPollAt: 0,
  isRefreshing: false,
};

const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes (matches edge cache)

const VALID_VIEWS = new Set(["spotlight", "map", "timeline", "network", "sources"]);
const VALID_WINDOWS = new Set(["1d", "7d", "30d"]);
const VALID_CONTINENTS = new Set(["ALL", "EU", "AS", "NA", "SA", "AF", "OC"]);

function syncUrlState() {
  const url = new URL(window.location.href);
  const setOrDel = (key, val, defaultVal = null) => {
    if (val && val !== defaultVal) {
      url.searchParams.set(key, val);
    } else {
      url.searchParams.delete(key);
    }
  };
  setOrDel("view", state.activeView, "spotlight");
  setOrDel("window", state.windowKey, "7d");
  setOrDel("country", state.selectedCountry);
  setOrDel("lens", state.mediaLens, "ALL");
  setOrDel("continent", state.continent, "ALL");
  setOrDel("date", state.selectedDay);
  setOrDel("mode", state.activeView === "timeline" ? state.timelineMode : null, "stream");
  window.history.replaceState({}, "", url.toString());
}

function buildSharePayload() {
  syncUrlState();
  const shareUrl = window.location.href;
  const parts = [];
  const winLabel = state.windowKey === "1d" ? "24h" : state.windowKey;
  const lensMeta = state.data ? getLensMeta(state.data, state.mediaLens) : { key: "ALL", label: "All Global" };
  const rankings = state.data ? getActiveRankings(state.data, state.windowKey, state.mediaLens) : [];
  const datePart = state.selectedDay ? ` on ${formatDayLabel(state.selectedDay)}` : "";

  let text = "";
  if (state.selectedCountry) {
    const c = rankings.find((r) => r.iso3 === state.selectedCountry)
      || (state.data?.summary?.rankings?.[state.windowKey] || []).find((r) => r.iso3 === state.selectedCountry);
    const name = c ? c.name : state.selectedCountry;
    parts.push(name);
    if (c) {
      const topicStr = c.topics && c.topics.length ? ` (${c.topics.slice(0, 3).join(", ")})` : "";
      const lensStr = lensMeta.key !== "ALL" ? ` through ${lensMeta.label} media` : " in the global news spotlight";
      text = `${name} is #${c.rank}${lensStr}${datePart}${topicStr} — ${c.articles} stories across ${c.publishers} publishers on The Newsroom.`;
    } else {
      text = `Global news coverage of ${name}${datePart} on The Newsroom.`;
    }
  } else if (lensMeta.key !== "ALL") {
    parts.push(`${lensMeta.label} Lens`);
    const top3 = rankings.slice(0, 3).map((r) => r.name).join(", ");
    text = top3
      ? `Through the ${lensMeta.label} Media Lens${datePart}: ${top3} lead the news spotlight (${winLabel}) on The Newsroom.`
      : `World news through the ${lensMeta.label} Media Lens${datePart} on The Newsroom.`;
  } else {
    const viewNames = {
      spotlight: "Global Spotlight",
      map: "World Attention Map",
      timeline: state.timelineMode === "matrix" ? "Country × Day Matrix" : "Coverage Timeline",
      network: "Geopolitical Relations",
      sources: "Worldwide Sources",
    };
    parts.push(viewNames[state.activeView] || "Global Spotlight");
    const top3 = rankings.slice(0, 3).map((r) => r.name).join(", ");
    const pubs = state.data?.summary?.stats?.active_publishers || 58;
    text = top3
      ? `${viewNames[state.activeView] || "Global Spotlight"}${datePart}: ${top3} lead worldwide news coverage (${winLabel}) across ${pubs} publishers on The Newsroom.`
      : `Which country is in the global spotlight${datePart}? Explore The Newsroom.`;
  }

  parts.push(winLabel);
  if (state.selectedDay) parts.push(formatShortDay(state.selectedDay));
  if (state.continent !== "ALL") parts.push(state.continent);

  return {
    url: shareUrl,
    text,
    contextLabel: parts.join(" · "),
  };
}

function buildEffectiveData() {
  if (!state.liveData) return null;
  if (!state.selectedDay || !state.activeSnapshot) {
    return state.liveData;
  }
  const snap = state.activeSnapshot;
  const headlinesItems =
    state.extraWindowHeadlines && state.extraWindowHeadlines.length
      ? state.extraWindowHeadlines
      : snap.headlines || [];

  return {
    ...state.liveData,
    summary: {
      ...state.liveData.summary,
      reference_day: snap.day,
      briefing: snap.briefing || state.liveData.summary.briefing,
      perspectives: snap.perspectives || state.liveData.summary.perspectives,
      rankings: snap.rankings || state.liveData.summary.rankings,
    },
    headlines: {
      updated_at: snap.updated_at || state.liveData.headlines.updated_at,
      items: headlinesItems,
    },
    network: snap.network || state.liveData.network,
  };
}

function stopPlayback() {
  if (state.playTimer !== null) {
    clearInterval(state.playTimer);
    state.playTimer = null;
  }
  const playBtn = document.getElementById("time-play");
  if (playBtn) {
    playBtn.textContent = "▶";
    playBtn.classList.remove("playing");
  }
}

function renderTimeBar() {
  const bar = document.getElementById("timebar");
  const days = state.availableDays;
  if (!days.length) {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");

  const slider = document.getElementById("time-slider");
  const badge = document.getElementById("time-badge");
  const dateLabel = document.getElementById("time-date-label");
  const teaser = document.getElementById("time-teaser");
  const liveBtn = document.getElementById("time-live-btn");
  const prevBtn = document.getElementById("time-prev");
  const nextBtn = document.getElementById("time-next");

  const maxIdx = days.length - 1;
  slider.min = "0";
  slider.max = String(maxIdx);

  const currentIdx = state.selectedDay
    ? Math.max(0, days.findIndex((d) => d.day === state.selectedDay))
    : maxIdx;
  slider.value = String(currentIdx);

  const entry = days[currentIdx];
  const isLive = !state.selectedDay;

  badge.textContent = isLive ? "LIVE" : "ARCHIVE";
  badge.classList.toggle("live", isLive);
  badge.classList.toggle("archive", !isLive);
  liveBtn.classList.toggle("hidden", isLive);

  dateLabel.textContent = formatDayLabel(entry?.day || state.liveData.summary.reference_day);
  if (entry && entry.top_country) {
    const artPart =
      typeof entry.articles === "number"
        ? ` · ${entry.articles} ${entry.articles === 1 ? "story" : "stories"}`
        : "";
    teaser.textContent = `#1 ${entry.top_country}${artPart}`;
  } else {
    teaser.textContent = "";
  }

  document.getElementById("time-min-label").textContent = formatShortDay(days[0].day);
  document.getElementById("time-max-label").textContent = formatShortDay(days[maxIdx].day);

  prevBtn.disabled = currentIdx <= 0;
  nextBtn.disabled = currentIdx >= maxIdx;
}

async function maybeBackfillCountryHeadlines() {
  state.extraWindowHeadlines = null;
  if (!state.selectedDay || !state.activeSnapshot || !state.selectedCountry || state.windowKey === "1d") {
    return;
  }
  const dayItems = state.activeSnapshot.headlines || [];
  const hasMatchesOnDay = dayItems.some((it) =>
    it.countries.some((c) => c.iso3 === state.selectedCountry)
  );
  if (hasMatchesOnDay) return;

  // Country ranked in the rolling 7d/30d window ending on selectedDay, but had 0 articles on selectedDay itself.
  // Load up to 6 preceding available days from archive cache so the user still gets clickable historical URLs.
  const idx = state.availableDays.findIndex((d) => d.day === state.selectedDay);
  if (idx <= 0) return;
  const lookbackDays = state.availableDays.slice(Math.max(0, idx - 6), idx).reverse();
  const token = state.loadToken;

  const extra = [...dayItems];
  const seen = new Set(extra.map((i) => i.id));
  for (const meta of lookbackDays) {
    try {
      const snap = await loadArchiveDay(meta.day);
      if (token !== state.loadToken) return;
      for (const item of snap.headlines || []) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          extra.push(item);
        }
      }
    } catch {
      // Ignore missing historical file
    }
  }
  if (token !== state.loadToken) return;
  state.extraWindowHeadlines = extra;
  state.data = buildEffectiveData();
}

async function selectArchiveIndex(idx, { keepPlaying = false } = {}) {
  const days = state.availableDays;
  if (!days.length) return;
  const clamped = Math.max(0, Math.min(days.length - 1, idx));
  if (!keepPlaying) stopPlayback();

  const token = ++state.loadToken;
  state.extraWindowHeadlines = null;

  if (clamped === days.length - 1) {
    // Latest day -> return to Live mode
    state.selectedDay = null;
    state.activeSnapshot = null;
    state.data = buildEffectiveData();
    syncUrlState();
    renderTimeBar();
    renderStatusStrip();
    renderActiveView();
    return;
  }

  const targetDay = days[clamped].day;
  state.selectedDay = targetDay;
  renderTimeBar();

  try {
    const snap = await loadArchiveDay(targetDay);
    if (token !== state.loadToken) return;
    state.activeSnapshot = snap;
    state.data = buildEffectiveData();
    syncUrlState();
    await maybeBackfillCountryHeadlines();
    if (token !== state.loadToken) return;
    renderTimeBar();
    renderStatusStrip();
    renderActiveView();

    // Pre-fetch next day during playback for smooth stepping
    if (keepPlaying && clamped + 1 < days.length - 1) {
      loadArchiveDay(days[clamped + 1].day).catch(() => {});
    }
  } catch (err) {
    if (token !== state.loadToken) return;
    console.error("Failed to load archive day:", err);
  }
}

function togglePlayback() {
  if (state.playTimer !== null) {
    stopPlayback();
    return;
  }
  const days = state.availableDays;
  if (days.length < 2) return;

  const playBtn = document.getElementById("time-play");
  playBtn.textContent = "❚❚";
  playBtn.classList.add("playing");

  const currentIdx = state.selectedDay
    ? days.findIndex((d) => d.day === state.selectedDay)
    : days.length - 1;
  let nextIdx = currentIdx >= days.length - 1 ? 0 : currentIdx + 1;

  selectArchiveIndex(nextIdx, { keepPlaying: true });
  state.playTimer = setInterval(() => {
    nextIdx += 1;
    if (nextIdx >= days.length) {
      stopPlayback();
      return;
    }
    selectArchiveIndex(nextIdx, { keepPlaying: true });
  }, 1300);
}

function setView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const active = btn.dataset.view === viewName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".view-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `view-${viewName}`);
  });
  syncUrlState();
  renderActiveView();
}

function scrollToSelectedCountry() {
  if (!state.selectedCountry) return;
  requestAnimationFrame(() => {
    const row = document.querySelector(`#rainbow-list .rainbow-row[data-iso="${CSS.escape(state.selectedCountry)}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.remove("just-focused");
    void row.offsetWidth;
    row.classList.add("just-focused");
  });
}

function inspectCountry(iso3) {
  state.selectedCountry = iso3;
  if (state.activeView !== "spotlight") {
    setView("spotlight");
  } else {
    syncUrlState();
  }
  maybeBackfillCountryHeadlines().then(() => {
    renderActiveView();
    scrollToSelectedCountry();
  });
}

function resetFiltersForGlobalView() {
  state.mediaLens = "ALL";
  state.continent = "ALL";
  state.searchQuery = "";
  document.querySelectorAll(".lens-chip").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.lens === "ALL");
  });
  document.querySelectorAll("#continent-filters .chip").forEach((c) => {
    c.classList.toggle("active", c.dataset.continent === "ALL");
  });
  const searchInput = document.getElementById("headline-search");
  if (searchInput) searchInput.value = "";
}

const callbacks = {
  onSelectCountry(iso3) {
    state.selectedCountry = iso3;
    syncUrlState();
    maybeBackfillCountryHeadlines().then(() => renderActiveView());
  },
  onSelectBriefingCountry(iso3) {
    resetFiltersForGlobalView();
    state.selectedCountry = iso3;
    syncUrlState();
    maybeBackfillCountryHeadlines().then(() => {
      renderActiveView();
      scrollToSelectedCountry();
    });
  },
  onResetLens() {
    state.mediaLens = "ALL";
    document.querySelectorAll(".lens-chip").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.lens === "ALL");
    });
    syncUrlState();
    renderActiveView();
  },
  onInspectCountry: inspectCountry,
  onInspectCountryAtDay(iso3, dayStr) {
    state.selectedCountry = iso3;
    const idx = state.availableDays.findIndex((d) => d.day === dayStr);
    if (idx !== -1) {
      setView("spotlight");
      selectArchiveIndex(idx);
    } else {
      inspectCountry(iso3);
    }
  },
};

function renderStatusStrip() {
  const { summary } = state.liveData;
  const stats = summary.stats || {};
  document.getElementById("stat-updated").textContent = formatUpdated(summary.updated_at);
  if (state.selectedDay && state.activeSnapshot?.stats) {
    const s = state.activeSnapshot.stats;
    document.getElementById("stat-articles").textContent = `${s.articles} (day)`;
    document.getElementById("stat-publishers").textContent = String(s.publishers);
    document.getElementById("stat-countries").textContent = String(s.countries);
  } else {
    document.getElementById("stat-articles").textContent = (stats.analyzed_articles ?? 0).toLocaleString();
    document.getElementById("stat-publishers").textContent = String(stats.active_publishers ?? 0);
    document.getElementById("stat-countries").textContent = String(stats.countries_covered ?? 0);
  }
}

function renderActiveView() {
  if (!state.data) return;
  switch (state.activeView) {
    case "spotlight":
      renderSpotlight(state, callbacks);
      break;
    case "map":
      renderWorldMap(state, callbacks);
      break;
    case "timeline":
      renderTimeline(state, callbacks);
      break;
    case "network":
      renderNetwork(state, callbacks);
      break;
    case "sources":
      renderSources(state);
      break;
  }
}

function bindTooltips() {
  let activeEl = null;

  const positionFromElement = (el) => {
    const rect = el.getBoundingClientRect();
    showTooltip(el.dataset.tip, {
      clientX: rect.left + rect.width / 2,
      clientY: rect.bottom + 4,
    });
  };

  document.addEventListener("mouseover", (e) => {
    const tipEl = e.target.closest?.("[data-tip]");
    if (tipEl) {
      activeEl = tipEl;
      showTooltip(tipEl.dataset.tip, e);
    }
  });

  document.addEventListener("mousemove", (e) => {
    if (activeEl && activeEl.contains(e.target)) {
      showTooltip(activeEl.dataset.tip, e);
    }
  });

  document.addEventListener("mouseout", (e) => {
    if (!activeEl) return;
    const related = e.relatedTarget;
    if (!related || !activeEl.contains(related)) {
      activeEl = null;
      hideTooltip();
    }
  });

  document.addEventListener("focusin", (e) => {
    const tipEl = e.target.closest?.("[data-tip]");
    if (tipEl) {
      activeEl = tipEl;
      positionFromElement(tipEl);
    }
  });

  document.addEventListener("focusout", () => {
    if (activeEl) {
      activeEl = null;
      hideTooltip();
    }
  });

  document.addEventListener("click", (e) => {
    const tipBtn = e.target.closest?.(".info-tip");
    if (tipBtn) {
      e.stopPropagation();
      e.preventDefault();
      activeEl = tipBtn;
      positionFromElement(tipBtn);
    }
  });
}

function bindShareMenu() {
  const trigger = document.getElementById("share-btn");
  const popover = document.getElementById("share-popover");
  const urlInput = document.getElementById("share-url-input");
  const copyBtn = document.getElementById("share-copy-btn");
  const contextLabel = document.getElementById("share-context-label");
  const nativeBtn = document.getElementById("share-native");
  if (!trigger || !popover) return;

  if (typeof navigator.share === "function") {
    nativeBtn.classList.remove("hidden");
  }

  const closePopover = () => {
    popover.classList.add("hidden");
    trigger.setAttribute("aria-expanded", "false");
  };

  const refreshLinks = () => {
    const { url, text, contextLabel: ctx } = buildSharePayload();
    urlInput.value = url;
    contextLabel.textContent = ctx;
    copyBtn.textContent = "Copy";
    copyBtn.classList.remove("copied");

    const encUrl = encodeURIComponent(url);
    const encText = encodeURIComponent(text);
    const encCombined = encodeURIComponent(`${text} ${url}`);

    document.getElementById("share-x").href = `https://x.com/intent/tweet?text=${encText}&url=${encUrl}`;
    document.getElementById("share-bsky").href = `https://bsky.app/intent/compose?text=${encCombined}`;
    document.getElementById("share-li").href = `https://www.linkedin.com/sharing/share-offsite/?url=${encUrl}`;
    document.getElementById("share-tg").href = `https://t.me/share/url?url=${encUrl}&text=${encText}`;
    document.getElementById("share-wa").href = `https://wa.me/?text=${encCombined}`;
  };

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = !popover.classList.contains("hidden");
    if (isOpen) {
      closePopover();
    } else {
      refreshLinks();
      popover.classList.remove("hidden");
      trigger.setAttribute("aria-expanded", "true");
    }
  });

  copyBtn.addEventListener("click", async () => {
    const textToCopy = urlInput.value;
    try {
      await navigator.clipboard.writeText(textToCopy);
    } catch {
      urlInput.select();
      document.execCommand("copy");
    }
    copyBtn.textContent = "Copied ✓";
    copyBtn.classList.add("copied");
  });

  nativeBtn.addEventListener("click", async () => {
    const { url, text } = buildSharePayload();
    try {
      await navigator.share({ title: "The Newsroom", text, url });
      closePopover();
    } catch {
      // User cancelled native share sheet
    }
  });

  document.addEventListener("click", (e) => {
    if (!popover.classList.contains("hidden") && !e.target.closest(".share-wrap")) {
      closePopover();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !popover.classList.contains("hidden")) {
      closePopover();
    }
  });
}

async function reloadLiveData({ force = false } = {}) {
  if (state.isRefreshing) return;
  const refreshBtn = document.getElementById("refresh-btn");
  const updatePill = document.getElementById("update-pill");
  state.isRefreshing = true;
  refreshBtn?.classList.remove("fresh");
  refreshBtn?.classList.add("spinning");

  try {
    const currentStamp = state.liveData?.summary?.updated_at;
    let hasNewer = force;
    if (!force) {
      const remote = await checkRemoteVersion();
      state.lastPollAt = Date.now();
      hasNewer = Boolean(remote?.updated_at && remote.updated_at !== currentStamp);
    }

    if (hasNewer) {
      clearArchiveCache();
      state.liveData = await loadAllData({ bustCache: true });
      state.availableDays = state.liveData.summary.available_days || [];
      if (state.selectedDay) {
        const stillExists = state.availableDays.some((d) => d.day === state.selectedDay);
        if (stillExists) {
          state.activeSnapshot = await loadArchiveDay(state.selectedDay);
        } else {
          state.selectedDay = null;
          state.activeSnapshot = null;
        }
      }
      state.data = buildEffectiveData();
      await maybeBackfillCountryHeadlines();
      updatePill?.classList.add("hidden");
      renderTimeBar();
      renderStatusStrip();
      renderActiveView();
    }

    if (refreshBtn) {
      refreshBtn.classList.add("fresh");
      refreshBtn.title = hasNewer ? "Updated to latest data" : "Already up to date";
      setTimeout(() => {
        refreshBtn.classList.remove("fresh");
        refreshBtn.title = "Check for fresh data";
      }, 2200);
    }
  } catch (err) {
    console.warn("Refresh check failed:", err);
  } finally {
    state.isRefreshing = false;
    refreshBtn?.classList.remove("spinning");
  }
}

async function pollForUpdate() {
  if (!state.liveData || document.visibilityState !== "visible" || state.isRefreshing) return;
  state.lastPollAt = Date.now();
  try {
    const remote = await checkRemoteVersion();
    const currentStamp = state.liveData.summary?.updated_at;
    if (remote?.updated_at && currentStamp && remote.updated_at !== currentStamp) {
      document.getElementById("update-pill")?.classList.remove("hidden");
    }
  } catch {
    // Ignore transient network hiccups during background poll
  }
}

function startUpdatePolling() {
  state.lastPollAt = Date.now();
  setInterval(pollForUpdate, POLL_INTERVAL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - state.lastPollAt >= POLL_INTERVAL_MS) {
      pollForUpdate();
    }
  });
}

function bindControls() {
  bindTooltips();
  bindShareMenu();
  document.getElementById("refresh-btn")?.addEventListener("click", () => reloadLiveData({ force: false }));
  document.getElementById("update-pill")?.addEventListener("click", () => reloadLiveData({ force: true }));
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });

  document.querySelectorAll(".win-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.windowKey = btn.dataset.window;
      document.querySelectorAll(".win-btn").forEach((b) => b.classList.toggle("active", b === btn));
      syncUrlState();
      maybeBackfillCountryHeadlines().then(() => renderActiveView());
    });
  });

  document.querySelectorAll("#continent-filters .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.continent = chip.dataset.continent;
      document.querySelectorAll("#continent-filters .chip").forEach((c) => c.classList.toggle("active", c === chip));
      syncUrlState();
      renderActiveView();
    });
  });

  const setMediaLens = (lensKey) => {
    state.mediaLens = lensKey;
    document.querySelectorAll(".lens-chip").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.lens === lensKey);
    });
    syncUrlState();
    renderActiveView();
  };

  document.querySelectorAll(".lens-chip").forEach((btn) => {
    btn.addEventListener("click", () => setMediaLens(btn.dataset.lens));
  });

  document.getElementById("group-stories-toggle").addEventListener("change", (e) => {
    state.groupStories = e.target.checked;
    renderActiveView();
  });

  document.getElementById("color-by-continent").addEventListener("change", (e) => {
    state.colorByContinent = e.target.checked;
    renderActiveView();
  });

  document.getElementById("clear-country-btn").addEventListener("click", () => {
    state.selectedCountry = null;
    state.extraWindowHeadlines = null;
    state.data = buildEffectiveData();
    syncUrlState();
    renderActiveView();
  });

  document.getElementById("headline-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderActiveView();
  });

  document.getElementById("intl-only-toggle").addEventListener("change", (e) => {
    state.intlOnly = e.target.checked;
    renderActiveView();
  });

  document.querySelectorAll("#timeline-mode .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.timelineMode = btn.dataset.mode;
      document.querySelectorAll("#timeline-mode .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      syncUrlState();
      renderActiveView();
    });
  });

  // Time Machine controls
  const slider = document.getElementById("time-slider");
  slider.addEventListener("input", (e) => {
    selectArchiveIndex(Number(e.target.value));
  });
  document.getElementById("time-prev").addEventListener("click", () => {
    selectArchiveIndex(Number(slider.value) - 1);
  });
  document.getElementById("time-next").addEventListener("click", () => {
    selectArchiveIndex(Number(slider.value) + 1);
  });
  document.getElementById("time-play").addEventListener("click", togglePlayback);
  document.getElementById("time-live-btn").addEventListener("click", () => {
    selectArchiveIndex(state.availableDays.length - 1);
  });

  const themeBtn = document.getElementById("theme-toggle");
  const savedTheme = localStorage.getItem("newsroom-theme");
  if (savedTheme === "light" || savedTheme === "dark") {
    document.documentElement.setAttribute("data-theme", savedTheme);
  }
  const syncThemeIcon = () => {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    themeBtn.querySelector(".theme-icon").textContent = isLight ? "☾" : "☀";
  };
  syncThemeIcon();

  themeBtn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("newsroom-theme", next);
    syncThemeIcon();
    renderActiveView();
  });
}

async function init() {
  bindControls();
  const loading = document.getElementById("loading-banner");
  const errBox = document.getElementById("error-banner");

  try {
    state.liveData = await loadAllData();
    state.availableDays = state.liveData.summary.available_days || [];
    state.data = buildEffectiveData();
    loading.classList.add("hidden");

    const params = new URLSearchParams(window.location.search);

    const reqView = params.get("view");
    if (reqView && VALID_VIEWS.has(reqView)) {
      state.activeView = reqView;
      document.querySelectorAll(".tab-btn").forEach((btn) => {
        const active = btn.dataset.view === reqView;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll(".view-panel").forEach((panel) => {
        panel.classList.toggle("active", panel.id === `view-${reqView}`);
      });
    }

    const reqWin = params.get("window");
    if (reqWin && VALID_WINDOWS.has(reqWin)) {
      state.windowKey = reqWin;
      document.querySelectorAll(".win-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.window === reqWin);
      });
    }

    const reqCont = params.get("continent")?.toUpperCase();
    if (reqCont && VALID_CONTINENTS.has(reqCont)) {
      state.continent = reqCont;
      document.querySelectorAll("#continent-filters .chip").forEach((c) => {
        c.classList.toggle("active", c.dataset.continent === reqCont);
      });
    }

    const reqMode = params.get("mode");
    if (reqMode === "matrix" || reqMode === "stream") {
      state.timelineMode = reqMode;
      document.querySelectorAll("#timeline-mode .seg-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.mode === reqMode);
      });
    }

    const reqCountry = params.get("country")?.toUpperCase();
    if (reqCountry && /^[A-Z]{3}$/.test(reqCountry)) {
      state.selectedCountry = reqCountry;
    }

    const requestedLens = params.get("lens")?.toUpperCase();
    if (requestedLens && state.liveData.summary.perspectives?.[requestedLens]) {
      state.mediaLens = requestedLens;
      document.querySelectorAll(".lens-chip").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.lens === requestedLens);
      });
    }

    const requestedDate = params.get("date");
    const reqIdx = requestedDate
      ? state.availableDays.findIndex((d) => d.day === requestedDate)
      : -1;

    renderTimeBar();
    renderStatusStrip();
    if (reqIdx !== -1 && reqIdx < state.availableDays.length - 1) {
      await selectArchiveIndex(reqIdx);
    } else {
      renderActiveView();
    }
    startUpdatePolling();
  } catch (err) {
    loading.classList.add("hidden");
    errBox.textContent = `Could not load spotlight data: ${err.message}. Run 'thenewsroom run' and serve via 'thenewsroom serve'.`;
    errBox.classList.remove("hidden");
  }
}

init();

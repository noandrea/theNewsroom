import {
  formatDayLabel,
  formatShortDay,
  formatUpdated,
  hideTooltip,
  loadAllData,
  loadArchiveDay,
  showTooltip,
} from "./data.js?v=2026.3";
import { renderNetwork } from "./views/network.js?v=2026.3";
import { renderSources } from "./views/sources.js?v=2026.3";
import { renderSpotlight } from "./views/spotlight.js?v=2026.3";
import { renderTimeline } from "./views/timeline.js?v=2026.3";
import { renderWorldMap } from "./views/worldmap.js?v=2026.3";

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
};

function syncDateUrl(dayStr) {
  const url = new URL(window.location.href);
  if (dayStr) {
    url.searchParams.set("date", dayStr);
  } else {
    url.searchParams.delete("date");
  }
  window.history.replaceState({}, "", url.toString());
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
    const artPart = typeof entry.articles === "number" ? ` · ${entry.articles} stories` : "";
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
    syncDateUrl(null);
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
    syncDateUrl(targetDay);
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
  renderActiveView();
}

function inspectCountry(iso3) {
  state.selectedCountry = iso3;
  if (state.activeView !== "spotlight") {
    setView("spotlight");
  }
  maybeBackfillCountryHeadlines().then(() => renderActiveView());
}

const callbacks = {
  onSelectCountry(iso3) {
    state.selectedCountry = iso3;
    maybeBackfillCountryHeadlines().then(() => renderActiveView());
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

function bindControls() {
  bindTooltips();
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });

  document.querySelectorAll(".win-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.windowKey = btn.dataset.window;
      document.querySelectorAll(".win-btn").forEach((b) => b.classList.toggle("active", b === btn));
      maybeBackfillCountryHeadlines().then(() => renderActiveView());
    });
  });

  document.querySelectorAll("#continent-filters .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.continent = chip.dataset.continent;
      document.querySelectorAll("#continent-filters .chip").forEach((c) => c.classList.toggle("active", c === chip));
      renderActiveView();
    });
  });

  const setMediaLens = (lensKey) => {
    state.mediaLens = lensKey;
    document.querySelectorAll(".lens-chip").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.lens === lensKey);
    });
    const url = new URL(window.location.href);
    if (lensKey && lensKey !== "ALL") {
      url.searchParams.set("lens", lensKey);
    } else {
      url.searchParams.delete("lens");
    }
    window.history.replaceState({}, "", url.toString());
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
    const requestedLens = params.get("lens");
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
  } catch (err) {
    loading.classList.add("hidden");
    errBox.textContent = `Could not load spotlight data: ${err.message}. Run 'thenewsroom run' and serve via 'thenewsroom serve'.`;
    errBox.classList.remove("hidden");
  }
}

init();

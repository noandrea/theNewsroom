import { formatUpdated, loadAllData } from "./data.js";
import { renderNetwork } from "./views/network.js";
import { renderSources } from "./views/sources.js";
import { renderSpotlight } from "./views/spotlight.js";
import { renderTimeline } from "./views/timeline.js";
import { renderWorldMap } from "./views/worldmap.js";

const state = {
  data: null,
  activeView: "spotlight",
  windowKey: "7d",
  continent: "ALL",
  selectedCountry: null,
  colorByContinent: false,
  searchQuery: "",
  intlOnly: false,
  timelineMode: "stream",
};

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
  } else {
    renderActiveView();
  }
}

const callbacks = {
  onSelectCountry(iso3) {
    state.selectedCountry = iso3;
    renderActiveView();
  },
  onInspectCountry: inspectCountry,
};

function renderStatusStrip() {
  const { summary } = state.data;
  const stats = summary.stats || {};
  document.getElementById("stat-updated").textContent = formatUpdated(summary.updated_at);
  document.getElementById("stat-articles").textContent = (stats.analyzed_articles ?? 0).toLocaleString();
  document.getElementById("stat-publishers").textContent = String(stats.active_publishers ?? 0);
  document.getElementById("stat-countries").textContent = String(stats.countries_covered ?? 0);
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

function bindControls() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });

  document.querySelectorAll(".win-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.windowKey = btn.dataset.window;
      document.querySelectorAll(".win-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderActiveView();
    });
  });

  document.querySelectorAll("#continent-filters .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.continent = chip.dataset.continent;
      document.querySelectorAll("#continent-filters .chip").forEach((c) => c.classList.toggle("active", c === chip));
      renderActiveView();
    });
  });

  document.getElementById("color-by-continent").addEventListener("change", (e) => {
    state.colorByContinent = e.target.checked;
    renderActiveView();
  });

  document.getElementById("clear-country-btn").addEventListener("click", () => {
    state.selectedCountry = null;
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
    state.data = await loadAllData();
    loading.classList.add("hidden");
    renderStatusStrip();
    renderActiveView();
  } catch (err) {
    loading.classList.add("hidden");
    errBox.textContent = `Could not load spotlight data: ${err.message}. Run 'thenewsroom run' and serve via 'thenewsroom serve'.`;
    errBox.classList.remove("hidden");
  }
}

init();

import { countryColor, escapeHtml, formatDayLabel, formatRelativeTime } from "../data.js";

export function renderSpotlight(state, callbacks) {
  const { data, windowKey, continent, selectedCountry, selectedDay, colorByContinent, searchQuery, intlOnly } = state;
  const rawRankings = data.summary.rankings[windowKey] || [];
  const filtered = continent === "ALL"
    ? rawRankings
    : rawRankings.filter((r) => r.continent_code === continent);

  renderRainbow(filtered, selectedCountry, colorByContinent, callbacks.onSelectCountry);
  renderInspector(filtered, rawRankings, selectedCountry, selectedDay);
  renderHeadlines(data.headlines.items || [], selectedCountry, selectedDay, searchQuery, intlOnly, callbacks.onSelectCountry);
}

function renderRainbow(rankings, selectedCountry, byContinent, onSelectCountry) {
  const container = document.getElementById("rainbow-list");
  if (!rankings.length) {
    container.innerHTML = `<div class="empty-state">No countries matched for this filter and time window.</div>`;
    return;
  }

  const maxScore = Math.max(...rankings.map((r) => r.score), 1);
  const topList = rankings.slice(0, 45);
  const html = topList
    .map((c, idx) => {
      const color = countryColor(c, idx, topList.length, byContinent);
      const pct = Math.max(4, Math.round((c.score / maxScore) * 100));
      const isSelected = selectedCountry === c.iso3;
      let trendHtml = "";
      if (typeof c.trend_pct === "number" && Math.abs(c.trend_pct) >= 10) {
        const cls = c.trend_pct > 0 ? "trend-up" : "trend-down";
        const sign = c.trend_pct > 0 ? "+" : "";
        trendHtml = `<span class="trend-badge ${cls} mono">${sign}${Math.round(c.trend_pct)}%</span>`;
      }

      return `
        <div class="rainbow-row ${isSelected ? "selected" : ""}" data-iso="${escapeHtml(c.iso3)}" role="button" tabindex="0">
          <div class="rainbow-fill" style="width:${pct}%;background:${color};"></div>
          <span class="rainbow-rank mono">#${c.rank}</span>
          <div class="rainbow-name-wrap">
            <span class="rainbow-name">${escapeHtml(c.name)}</span>
            <span class="rainbow-meta">${c.articles} articles · ${c.publishers} publishers · ${c.regions} ${c.regions === 1 ? "region" : "regions"}</span>
          </div>
          <div class="rainbow-bar-track" aria-hidden="true">
            <div class="rainbow-bar-inner" style="width:${pct}%;background:${color};"></div>
          </div>
          <div class="rainbow-stats">
            ${trendHtml}
            <span class="rainbow-score mono">${c.score.toFixed(1)}</span>
            <span class="rainbow-share mono">${c.share_pct.toFixed(1)}%</span>
          </div>
        </div>
      `;
    })
    .join("");

  container.innerHTML = html;

  container.querySelectorAll(".rainbow-row").forEach((row) => {
    const activate = () => {
      const iso = row.dataset.iso;
      onSelectCountry(selectedCountry === iso ? null : iso);
    };
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
  });
}

function renderInspector(filteredRankings, allRankings, selectedCountry, selectedDay) {
  const inspector = document.getElementById("country-inspector");
  const heading = document.getElementById("feed-heading");
  const sub = document.getElementById("feed-subheading");
  const clearBtn = document.getElementById("clear-country-btn");
  const daySuffix = selectedDay ? ` · ${formatDayLabel(selectedDay)}` : "";

  if (!selectedCountry) {
    inspector.classList.add("hidden");
    clearBtn.classList.add("hidden");
    heading.textContent = selectedDay ? `Headlines (${formatDayLabel(selectedDay)})` : "Latest Headlines";
    sub.textContent = selectedDay
      ? `Archived stories published on ${formatDayLabel(selectedDay)}`
      : "Substantive world stories across all tracked sources";
    return;
  }

  const info =
    filteredRankings.find((r) => r.iso3 === selectedCountry) ||
    allRankings.find((r) => r.iso3 === selectedCountry);

  clearBtn.classList.remove("hidden");
  heading.textContent = info ? `${info.name} Headlines${daySuffix}` : `${selectedCountry} Headlines${daySuffix}`;
  sub.textContent = info
    ? `${info.continent} · Ranked #${info.rank} (${info.share_pct.toFixed(1)}% global share)`
    : "Filtered stories";

  if (!info) {
    inspector.classList.add("hidden");
    return;
  }

  inspector.classList.remove("hidden");
  inspector.innerHTML = `
    <div class="insp-stat">
      <span class="insp-label">Spotlight</span>
      <span class="insp-val mono">${info.score.toFixed(2)}</span>
    </div>
    <div class="insp-stat">
      <span class="insp-label">Publishers</span>
      <span class="insp-val mono">${info.publishers}</span>
    </div>
    <div class="insp-stat">
      <span class="insp-label">Headlines</span>
      <span class="insp-val mono">${info.headlines}/${info.articles}</span>
    </div>
    <div class="insp-stat">
      <span class="insp-label">Cross-Border</span>
      <span class="insp-val mono">${Math.round(info.international_ratio * 100)}%</span>
    </div>
  `;
}

function renderHeadlines(items, selectedCountry, selectedDay, searchQuery, intlOnly, onSelectCountry) {
  const container = document.getElementById("headlines-list");
  const q = (searchQuery || "").trim().toLowerCase();

  const matching = items.filter((item) => {
    if (selectedCountry && !item.countries.some((c) => c.iso3 === selectedCountry)) {
      return false;
    }
    if (intlOnly) {
      if (selectedCountry) {
        if (item.origin_country === selectedCountry) return false;
      } else if (item.countries.every((c) => c.iso3 === item.origin_country)) {
        return false;
      }
    }
    if (q) {
      const hay = `${item.title} ${item.source} ${item.summary} ${item.countries.map((c) => c.name).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!matching.length) {
    const emptyMsg = selectedDay
      ? `No stories matching this filter on ${formatDayLabel(selectedDay)}.`
      : "No headlines match the current filters.";
    container.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  container.innerHTML = matching
    .slice(0, 80)
    .map((item) => {
      const tags = item.countries
        .slice(0, 5)
        .map(
          (c) =>
            `<button class="country-tag ${c.in_title ? "in-title" : ""}" data-iso="${escapeHtml(c.iso3)}" title="${c.in_title ? "Mentioned in headline" : "Mentioned in article"}">${escapeHtml(c.name)}</button>`
        )
        .join("");
      const summary = item.summary
        ? `<p class="headline-summary">${escapeHtml(item.summary)}</p>`
        : "";
      const timeText = selectedDay
        ? `${item.day}${item.published ? " · " + item.published.slice(11, 16) + "Z" : ""}`
        : formatRelativeTime(item.published);

      return `
        <article class="headline-item">
          <div class="headline-top">
            <span class="headline-source">${escapeHtml(item.source)}</span>
            <span class="mono">${escapeHtml(timeText)}</span>
          </div>
          <a class="headline-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>
          ${summary}
          <div class="headline-tags">${tags}</div>
        </article>
      `;
    })
    .join("");

  container.querySelectorAll(".country-tag").forEach((btn) => {
    btn.addEventListener("click", () => onSelectCountry(btn.dataset.iso));
  });
}

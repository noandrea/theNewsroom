import {
  countryColor,
  escapeHtml,
  formatDayLabel,
  formatRelativeTime,
  getActiveRankings,
  getLensMeta,
} from "../data.js?v=2026.4";

export function renderSpotlight(state, callbacks) {
  const {
    data,
    windowKey,
    continent,
    mediaLens,
    selectedCountry,
    selectedDay,
    colorByContinent,
    searchQuery,
    intlOnly,
    groupStories,
  } = state;

  const lensMeta = getLensMeta(data, mediaLens);
  const rawRankings = getActiveRankings(data, windowKey, mediaLens);
  const filtered =
    continent === "ALL"
      ? rawRankings
      : rawRankings.filter((r) => r.continent_code === continent);

  renderBriefing(data.summary.briefing, selectedDay, callbacks.onSelectBriefingCountry || callbacks.onSelectCountry);
  updateLensHeader(lensMeta, windowKey, data.summary.stats);
  renderRainbow(filtered, selectedCountry, colorByContinent, lensMeta, callbacks.onSelectCountry);
  renderInspector(filtered, rawRankings, selectedCountry, selectedDay, lensMeta);
  renderHeadlines(
    data.headlines.items || [],
    selectedCountry,
    selectedDay,
    lensMeta,
    searchQuery,
    intlOnly,
    groupStories,
    callbacks
  );
}

function renderTopicPills(topics) {
  if (!topics || !topics.length) return "";
  return `<div class="topic-pills">${topics
    .slice(0, 3)
    .map((t) => `<span class="topic-pill">${escapeHtml(t)}</span>`)
    .join("")}</div>`;
}

function renderBriefing(briefing, selectedDay, onSelectCountry) {
  const container = document.getElementById("briefing-strip");
  if (!container) return;
  if (!briefing || (!briefing.top_spotlight && !briefing.biggest_surge && !briefing.blindspot)) {
    container.innerHTML = "";
    return;
  }

  const cards = [];

  if (briefing.top_spotlight) {
    const t = briefing.top_spotlight;
    cards.push(`
      <article class="briefing-card spotlight" data-iso="${escapeHtml(t.iso3)}" role="button" tabindex="0">
        <span class="briefing-kicker kicker-with-tip">
          <span>${selectedDay ? "Spotlight · " + escapeHtml(formatDayLabel(selectedDay)) : "In the Spotlight"}</span>
          <span class="info-tip" tabindex="0" role="button" aria-label="About In the Spotlight" data-tip="<strong>In the Spotlight</strong>The #1 country globally by Spotlight Score—combining relevance-weighted articles, independent publisher count, and cross-continental breadth.">i</span>
        </span>
        <div class="briefing-title-row">
          <span class="briefing-country">${escapeHtml(t.name)}</span>
          <span class="briefing-metric mono">${t.share_pct.toFixed(1)}% global share</span>
        </div>
        <div class="briefing-detail">${t.articles} stories · ${t.publishers} publishers · ${t.regions} regions</div>
        ${renderTopicPills(t.topics)}
      </article>
    `);
  }

  if (briefing.biggest_surge) {
    const s = briefing.biggest_surge;
    const kicker = s.mode === "trend" ? "Biggest Surge" : "Breaking Momentum";
    const tipText =
      s.mode === "trend"
        ? "<strong>Biggest Surge</strong>The country with the sharpest percentage jump in Spotlight Score compared to the prior 7-day period."
        : "<strong>Breaking Momentum</strong>The country with the strongest concentration of breaking coverage in the last 24 hours across multiple publishers.";
    cards.push(`
      <article class="briefing-card surge" data-iso="${escapeHtml(s.iso3)}" role="button" tabindex="0">
        <span class="briefing-kicker kicker-with-tip">
          <span>${kicker}</span>
          <span class="info-tip" tabindex="0" role="button" aria-label="About ${kicker}" data-tip="${tipText}">i</span>
        </span>
        <div class="briefing-title-row">
          <span class="briefing-country">${escapeHtml(s.name)}</span>
          <span class="briefing-metric mono">${escapeHtml(s.metric_label)}</span>
        </div>
        <div class="briefing-detail">${escapeHtml(s.continent)} · Score ${s.score.toFixed(1)}</div>
        ${renderTopicPills(s.topics)}
      </article>
    `);
  }

  if (briefing.blindspot) {
    const b = briefing.blindspot;
    const regText = (b.covered_by_regions || []).join(" & ") || "Regional";
    const westLabel = b.western_publishers === 0 ? "0 in EU/NA" : `only ${b.western_publishers} in EU/NA`;
    cards.push(`
      <article class="briefing-card blindspot" data-iso="${escapeHtml(b.iso3)}" role="button" tabindex="0">
        <span class="briefing-kicker kicker-with-tip">
          <span>Regional Blindspot</span>
          <span class="info-tip" tabindex="0" role="button" aria-label="About Regional Blindspot" data-tip="<strong>Regional Blindspot</strong>A country receiving strong coverage from regional outlets (Africa, Asia, Middle East, or Latin America) while covered by 1 or fewer European/North American publishers.">i</span>
        </span>
        <div class="briefing-title-row">
          <span class="briefing-country">${escapeHtml(b.name)}</span>
          <span class="briefing-metric mono">${b.non_western_publishers} ${escapeHtml(regText)} pubs</span>
        </div>
        <div class="briefing-detail">${b.articles} stories · ${westLabel}</div>
        ${renderTopicPills(b.topics)}
      </article>
    `);
  }

  container.innerHTML = cards.join("");
  container.querySelectorAll(".briefing-card").forEach((card) => {
    const activate = (e) => {
      if (e.target && e.target.closest(".info-tip")) return;
      onSelectCountry(card.dataset.iso);
    };
    card.addEventListener("click", activate);
    card.addEventListener("keydown", (e) => {
      if (e.target && e.target.closest(".info-tip")) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onSelectCountry(card.dataset.iso);
      }
    });
  });
}

function updateLensHeader(lensMeta, windowKey, stats) {
  const note = document.getElementById("lens-note");
  const heading = document.getElementById("rainbow-heading");
  const sub = document.getElementById("rainbow-sub");
  if (!note || !heading || !sub) return;

  if (lensMeta.key === "ALL") {
    const pubs = stats?.active_publishers ?? 45;
    note.textContent = `Comparing all ${pubs} worldwide publishers`;
    heading.textContent = "Spotlight Spectrum";
    sub.textContent = "Proportional share of worldwide news coverage. Click a country to filter stories.";
  } else {
    const winLabel = windowKey === "1d" ? "24h" : "7d";
    note.textContent = `Viewing through ${lensMeta.label} newsrooms (${winLabel}) · badges show shift vs global rank`;
    heading.textContent = `${lensMeta.label} Media Lens`;
    sub.textContent = `Which countries ${lensMeta.label} outlets put in the spotlight. Click any row to read their stories.`;
  }
}

function renderRainbow(rankings, selectedCountry, byContinent, lensMeta, onSelectCountry) {
  const container = document.getElementById("rainbow-list");
  if (!rankings.length) {
    container.innerHTML = `<div class="empty-state">No countries matched for this lens, filter, and time window.</div>`;
    return;
  }

  const maxScore = Math.max(...rankings.map((r) => r.score), 1);
  const selectedIdx = selectedCountry ? rankings.findIndex((r) => r.iso3 === selectedCountry) : -1;
  const visibleCount = selectedIdx >= 45 ? Math.min(rankings.length, selectedIdx + 3) : 45;
  const topList = rankings.slice(0, visibleCount);
  const isLens = lensMeta.key !== "ALL";

  const html = topList
    .map((c, idx) => {
      const color = countryColor(c, idx, topList.length, byContinent);
      const pct = Math.max(4, Math.round((c.score / maxScore) * 100));
      const isSelected = selectedCountry === c.iso3;

      let badgeHtml = "";
      if (isLens && typeof c.rank_delta === "number" && Math.abs(c.rank_delta) >= 2) {
        const cls = c.rank_delta > 0 ? "rank-delta-up" : "rank-delta-down";
        const arrow = c.rank_delta > 0 ? "▲ +" : "▼ ";
        badgeHtml = `<span class="rank-delta-badge ${cls} mono" title="Rank compared to global (#${c.global_rank})">${arrow}${c.rank_delta}</span>`;
      } else if (!isLens && typeof c.trend_pct === "number" && Math.abs(c.trend_pct) >= 10) {
        const cls = c.trend_pct > 0 ? "trend-up" : "trend-down";
        const sign = c.trend_pct > 0 ? "+" : "";
        badgeHtml = `<span class="trend-badge ${cls} mono">${sign}${Math.round(c.trend_pct)}%</span>`;
      }

      const artWord = c.articles === 1 ? "article" : "articles";
      const pubWord = c.publishers === 1 ? "publisher" : "publishers";
      const metaText = isLens
        ? `${c.articles} ${artWord} · ${c.publishers} ${lensMeta.label} ${c.publishers === 1 ? "pub" : "pubs"}`
        : `${c.articles} ${artWord} · ${c.publishers} ${pubWord} · ${c.regions} ${c.regions === 1 ? "region" : "regions"}`;

      return `
        <div class="rainbow-row ${isSelected ? "selected" : ""}" data-iso="${escapeHtml(c.iso3)}" role="button" tabindex="0">
          <div class="rainbow-fill" style="width:${pct}%;background:${color};"></div>
          <span class="rainbow-rank mono">#${c.rank}</span>
          <div class="rainbow-name-wrap">
            <span class="rainbow-name">${escapeHtml(c.name)}</span>
            <span class="rainbow-meta">${metaText}</span>
            ${renderTopicPills(c.topics)}
          </div>
          <div class="rainbow-bar-track" aria-hidden="true">
            <div class="rainbow-bar-inner" style="width:${pct}%;background:${color};"></div>
          </div>
          <div class="rainbow-stats">
            ${badgeHtml}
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

function renderInspector(filteredRankings, allRankings, selectedCountry, selectedDay, lensMeta) {
  const inspector = document.getElementById("country-inspector");
  const heading = document.getElementById("feed-heading");
  const sub = document.getElementById("feed-subheading");
  const clearBtn = document.getElementById("clear-country-btn");
  const daySuffix = selectedDay ? ` · ${formatDayLabel(selectedDay)}` : "";
  const lensPrefix = lensMeta.key !== "ALL" ? `${lensMeta.label} lens · ` : "";

  if (!selectedCountry) {
    inspector.classList.add("hidden");
    clearBtn.classList.add("hidden");
    heading.textContent = selectedDay ? `Headlines (${formatDayLabel(selectedDay)})` : "Latest Headlines";
    sub.textContent = selectedDay
      ? `${lensPrefix}Archived stories published on ${formatDayLabel(selectedDay)}`
      : `${lensPrefix}Substantive world stories across tracked sources`;
    return;
  }

  const info =
    filteredRankings.find((r) => r.iso3 === selectedCountry) ||
    allRankings.find((r) => r.iso3 === selectedCountry);

  clearBtn.classList.remove("hidden");
  heading.textContent = info ? `${info.name} Headlines${daySuffix}` : `${selectedCountry} Headlines${daySuffix}`;
  sub.textContent = info
    ? `${lensPrefix}${info.continent} · Ranked #${info.rank} (${info.share_pct.toFixed(1)}% share)`
    : `${lensPrefix}Filtered stories`;

  if (!info) {
    inspector.classList.add("hidden");
    return;
  }

  inspector.classList.remove("hidden");
  inspector.innerHTML = `
    <div class="insp-stat" data-tip="<strong>Spotlight Score</strong>Recency-weighted prominence score for this country in the active window.">
      <span class="insp-label">Spotlight</span>
      <span class="insp-val mono">${info.score.toFixed(2)}</span>
    </div>
    <div class="insp-stat" data-tip="<strong>Independent Publishers</strong>Distinct news networks covering this country (multiple feeds from the same network count once).">
      <span class="insp-label">Publishers</span>
      <span class="insp-val mono">${info.publishers}</span>
    </div>
    <div class="insp-stat" data-tip="<strong>Headline Salience</strong>Articles mentioning this country directly in the headline out of total matched stories.">
      <span class="insp-label">Headlines</span>
      <span class="insp-val mono">${info.headlines}/${info.articles}</span>
    </div>
    <div class="insp-stat" data-tip="<strong>Cross-Border Share</strong>Percentage of stories published by newsrooms headquartered outside this country.">
      <span class="insp-label">Cross-Border</span>
      <span class="insp-val mono">${Math.round(info.international_ratio * 100)}%</span>
    </div>
  `;
}

function renderHeadlineCard(item, siblings, selectedDay) {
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

  let clusterHtml = "";
  if (siblings && siblings.length > 0) {
    const pubSet = new Set([item.publisher, ...siblings.map((s) => s.publisher)].filter(Boolean));
    const childRows = siblings
      .map(
        (s) => `
          <div class="cluster-child">
            <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title)}</a>
            <span class="cluster-child-source">${escapeHtml(s.source)}</span>
          </div>
        `
      )
      .join("");
    clusterHtml = `
      <div class="cluster-footer">
        <button class="cluster-toggle" type="button" aria-expanded="false">
          <span>+${siblings.length} related ${siblings.length === 1 ? "article" : "articles"} (${pubSet.size} ${pubSet.size === 1 ? "publisher" : "publishers"}) ▾</span>
        </button>
        <div class="cluster-children hidden">${childRows}</div>
      </div>
    `;
  }

  return `
    <article class="headline-item">
      <div class="headline-top">
        <span class="headline-source">${escapeHtml(item.source)}</span>
        <span class="mono">${escapeHtml(timeText)}</span>
      </div>
      <a class="headline-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>
      ${summary}
      <div class="headline-tags">${tags}</div>
      ${clusterHtml}
    </article>
  `;
}

function renderHeadlines(
  items,
  selectedCountry,
  selectedDay,
  lensMeta,
  searchQuery,
  intlOnly,
  groupStories,
  callbacks
) {
  const onSelectCountry = callbacks.onSelectCountry;
  const container = document.getElementById("headlines-list");
  const q = (searchQuery || "").trim().toLowerCase();

  const matching = items.filter((item) => {
    if (lensMeta.regions && !lensMeta.regions.has(item.region)) {
      return false;
    }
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
    let emptyHtml;
    if (lensMeta.key !== "ALL" && selectedCountry) {
      emptyHtml = `<div class="empty-state">No stories for this country under the <strong>${escapeHtml(lensMeta.label)}</strong> lens.<br/><button class="ghost-btn reset-lens-btn" style="margin-top:10px;" type="button">Switch to All Global</button></div>`;
    } else {
      const emptyMsg = selectedDay
        ? `No stories matching this filter on ${formatDayLabel(selectedDay)}.`
        : "No headlines match the current filters.";
      emptyHtml = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    }
    container.innerHTML = emptyHtml;
    container.querySelector(".reset-lens-btn")?.addEventListener("click", () => {
      if (callbacks.onResetLens) callbacks.onResetLens();
    });
    return;
  }

  let html = "";
  if (groupStories) {
    const groups = [];
    const byCluster = new Map();
    for (const item of matching) {
      const cid = item.cluster_id || item.id;
      if (byCluster.has(cid)) {
        byCluster.get(cid).siblings.push(item);
      } else {
        const g = { lead: item, siblings: [] };
        byCluster.set(cid, g);
        groups.push(g);
      }
    }
    html = groups
      .slice(0, 60)
      .map((g) => renderHeadlineCard(g.lead, g.siblings, selectedDay))
      .join("");
  } else {
    html = matching
      .slice(0, 80)
      .map((item) => renderHeadlineCard(item, null, selectedDay))
      .join("");
  }

  container.innerHTML = html;

  container.querySelectorAll(".country-tag").forEach((btn) => {
    btn.addEventListener("click", () => onSelectCountry(btn.dataset.iso));
  });

  container.querySelectorAll(".cluster-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const children = btn.nextElementSibling;
      const expanded = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", String(!expanded));
      children.classList.toggle("hidden", expanded);
    });
  });
}

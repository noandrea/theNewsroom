import { escapeHtml, formatRelativeTime } from "../data.js?v=2026.4";

const REGION_LABELS = {
  INTL: "Global / Multilateral",
  NA: "North America",
  SA: "Latin America",
  EU: "Europe",
  ME: "Middle East",
  AF: "Africa",
  AS: "Asia",
  OC: "Oceania",
};

export function renderSources(state) {
  const mathEl = document.getElementById("math-explainer");
  const tableEl = document.getElementById("sources-table-wrap");
  const model = state.data.summary.scoring_model || {};
  const sources = state.data.sources.sources || [];

  mathEl.innerHTML = `
    <p>Each article is scanned with a longest-match-first country, capital, demonym, and alias recognizer with stop-phrase filtering (preventing false positives such as <em>New Jersey</em>, <em>Washington Post</em>, or <em>Latin America</em>).</p>
    <div class="formula-box mono">
      daily_score(c, d) = ln(1 + A) × (1 + ln(1 + S)) × (1 + ${model.region_breadth_bonus ?? 0.25} × max(0, R − 1))
    </div>
    <ul>
      <li><strong>Weighted Article Volume (A)</strong>: Title mentions carry <strong>${model.title_weight ?? 3}×</strong> weight over body mentions to measure each country's focus share <code>f</code>. Headline presence adds a <strong>+${Math.round((model.title_boost ?? 0.5) * 100)}%</strong> salience boost.</li>
      <li><strong>Home-Origin Dampening</strong>: Articles from an outlet reporting on its own home country are weighted at <strong>${model.home_origin_dampening ?? 0.65}×</strong>, rewarding genuine cross-border international attention.</li>
      <li><strong>Independent Publisher Consensus (S)</strong>: Deduplicated by publisher (so multiple feeds from the same network count once) with smooth logarithmic scaling—fixing the legacy integer-division bug that zeroed out single-source countries.</li>
      <li><strong>Global Breadth (R)</strong>: Distinct world regions covering the country on day <code>d</code> add a +25% bonus per additional region.</li>
      <li><strong>Recency Decay</strong>: Multi-day windows (7d / 30d) apply exponential decay with a <strong>${model.recency_half_life_days ?? 3}-day half-life</strong> so breaking stories surface immediately while sustained crises stay prominent.</li>
    </ul>
  `;

  if (!sources.length) {
    tableEl.innerHTML = `<div class="empty-state">No sources found.</div>`;
    return;
  }

  const rowsHtml = sources
    .map((s) => {
      const ok = !s.last_error && (s.last_status === 200 || s.last_status === 304);
      const statusHtml = ok
        ? `<span class="status-ok mono">OK (${s.last_status})</span>`
        : s.last_error
          ? `<span class="status-err" title="${escapeHtml(s.last_error)}">Error</span>`
          : `<span class="mono">—</span>`;
      return `
        <tr>
          <td>
            <strong>${escapeHtml(s.name)}</strong><br/>
            <span style="font-size:0.74rem;color:var(--text-faint);">${escapeHtml(s.publisher)} · ${escapeHtml(s.origin_country)}</span>
          </td>
          <td>${escapeHtml(REGION_LABELS[s.region] || s.region)}</td>
          <td class="mono">${s.total_articles}</td>
          <td class="mono">${s.countries_mentioned}</td>
          <td>${statusHtml}</td>
          <td class="mono">${escapeHtml(formatRelativeTime(s.last_update))}</td>
        </tr>
      `;
    })
    .join("");

  tableEl.innerHTML = `
    <table class="sources-table">
      <thead>
        <tr>
          <th>Source</th>
          <th>Region</th>
          <th>Articles</th>
          <th>Countries</th>
          <th>Status</th>
          <th>Updated</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

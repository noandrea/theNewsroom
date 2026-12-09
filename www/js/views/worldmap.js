import { escapeHtml, getActiveRankings, getLensMeta, hideTooltip, showTooltip } from "../data.js?v=2026.4";

let cachedWorldTopo = null;

async function getWorldTopology() {
  if (cachedWorldTopo) return cachedWorldTopo;
  const res = await fetch("https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json");
  if (!res.ok) throw new Error("Failed to load world-atlas TopoJSON");
  cachedWorldTopo = await res.json();
  return cachedWorldTopo;
}

export async function renderWorldMap(state, callbacks) {
  const container = document.getElementById("world-map-container");
  const legendEl = document.getElementById("map-legend");
  const lensMeta = getLensMeta(state.data, state.mediaLens);
  const rankings = getActiveRankings(state.data, state.windowKey, state.mediaLens);
  const filtered = state.continent === "ALL"
    ? rankings
    : rankings.filter((r) => r.continent_code === state.continent);

  const mapHeading = document.getElementById("map-heading");
  const mapSub = document.getElementById("map-sub");
  if (mapHeading && mapSub) {
    mapHeading.textContent =
      lensMeta.key === "ALL" ? "Global Attention Map" : `Attention Map · ${lensMeta.label} Media Lens`;
    mapSub.textContent =
      lensMeta.key === "ALL"
        ? "Choropleth shaded by Spotlight Score. Hover for breakdown, click any country to read its stories."
        : `Countries covered by ${lensMeta.label} outlets. Click any country to read its stories through this lens.`;
  }

  const byNumeric = new Map();
  const byName = new Map();
  for (const r of filtered) {
    if (r.iso_numeric) {
      byNumeric.set(String(r.iso_numeric).padStart(3, "0"), r);
    }
    byName.set(r.name.toLowerCase(), r);
  }

  let world;
  try {
    world = await getWorldTopology();
  } catch (err) {
    container.innerHTML = `<div class="empty-state">Unable to load world map geometry (${escapeHtml(err.message)}).</div>`;
    return;
  }

  const features = topojson.feature(world, world.objects.countries).features.filter(
    (f) => String(f.id) !== "010" // omit Antarctica for cleaner framing
  );

  const maxScore = Math.max(...filtered.map((r) => r.score), 1);
  const colorScale = d3.scaleSequential(d3.interpolateTurbo).domain([0, Math.log1p(maxScore)]);

  legendEl.innerHTML = `
    <span>Low</span>
    <span class="legend-bar" style="background: linear-gradient(90deg, ${colorScale(0)}, ${colorScale(Math.log1p(maxScore) * 0.35)}, ${colorScale(Math.log1p(maxScore) * 0.7)}, ${colorScale(Math.log1p(maxScore))});"></span>
    <span>High (${maxScore.toFixed(1)})</span>
  `;

  const width = 1040;
  const height = 520;
  const projection = d3.geoNaturalEarth1().fitExtent([[12, 12], [width - 12, height - 12]], {
    type: "FeatureCollection",
    features,
  });
  const path = d3.geoPath(projection);

  container.innerHTML = "";
  const svg = d3
    .select(container)
    .append("svg")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .attr("role", "img")
    .attr("aria-label", "Global news spotlight choropleth map");

  const g = svg.append("g");

  g.append("path")
    .datum(d3.geoGraticule10())
    .attr("d", path)
    .attr("fill", "none")
    .attr("stroke", "currentColor")
    .attr("stroke-opacity", 0.06);

  const isDark = document.documentElement.getAttribute("data-theme") !== "light";
  const emptyFill = isDark ? "#1a2234" : "#e2e8f0";
  const strokeCol = isDark ? "#0b0e14" : "#ffffff";

  g.selectAll("path.country")
    .data(features)
    .join("path")
    .attr("class", "country")
    .attr("d", path)
    .attr("fill", (d) => {
      const rec =
        byNumeric.get(String(d.id).padStart(3, "0")) ||
        byName.get((d.properties?.name || "").toLowerCase());
      return rec && rec.score > 0 ? colorScale(Math.log1p(rec.score)) : emptyFill;
    })
    .attr("stroke", strokeCol)
    .attr("stroke-width", 0.6)
    .style("cursor", (d) => {
      const rec =
        byNumeric.get(String(d.id).padStart(3, "0")) ||
        byName.get((d.properties?.name || "").toLowerCase());
      return rec ? "pointer" : "default";
    })
    .on("mousemove", (event, d) => {
      const rec =
        byNumeric.get(String(d.id).padStart(3, "0")) ||
        byName.get((d.properties?.name || "").toLowerCase());
      const label = rec ? rec.name : d.properties?.name || "Unknown";
      if (!rec) {
        showTooltip(`<strong>${escapeHtml(label)}</strong><span>No substantive coverage in window</span>`, event);
        return;
      }
      const topicsLine =
        rec.topics && rec.topics.length
          ? `<div style="margin-top:3px;color:var(--text-muted);">Topics: ${escapeHtml(rec.topics.join(", "))}</div>`
          : "";
      showTooltip(
        `<strong>#${rec.rank} ${escapeHtml(rec.name)}</strong>
         <div>Spotlight Score: <span class="mono">${rec.score.toFixed(2)}</span> (${rec.share_pct.toFixed(1)}%)</div>
         <div>${rec.articles} articles · ${rec.publishers} publishers</div>
         ${topicsLine}`,
        event
      );
    })
    .on("mouseleave", hideTooltip)
    .on("click", (_, d) => {
      const rec =
        byNumeric.get(String(d.id).padStart(3, "0")) ||
        byName.get((d.properties?.name || "").toLowerCase());
      if (rec) {
        hideTooltip();
        callbacks.onInspectCountry(rec.iso3);
      }
    });

  svg.call(
    d3.zoom().scaleExtent([1, 6]).on("zoom", (event) => {
      g.attr("transform", event.transform);
    })
  );
}

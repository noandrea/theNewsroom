import { CONTINENT_COLORS, escapeHtml, hideTooltip, showTooltip } from "../data.js?v=2026.2";

export function renderNetwork(state, callbacks) {
  const container = document.getElementById("network-container");
  const pairsEl = document.getElementById("network-pairs");
  const { network } = state.data;

  const nodes = (network.nodes || []).slice(0, 22);
  const nodeSet = new Set(nodes.map((n) => n.iso3));
  const edges = (network.edges || []).filter(
    (e) => nodeSet.has(e.source) && nodeSet.has(e.target)
  );

  if (!nodes.length || !edges.length) {
    container.innerHTML = `<div class="empty-state">Not enough shared country articles yet to build a co-occurrence chord diagram.</div>`;
    pairsEl.innerHTML = "";
    return;
  }

  const idxByIso = new Map(nodes.map((n, i) => [n.iso3, i]));
  const nameByIso = new Map(nodes.map((n) => [n.iso3, n.name]));
  const n = nodes.length;
  const matrix = Array.from({ length: n }, () => Array(n).fill(0));

  for (const e of edges) {
    const i = idxByIso.get(e.source);
    const j = idxByIso.get(e.target);
    if (i !== undefined && j !== undefined) {
      matrix[i][j] += e.count;
      matrix[j][i] += e.count;
    }
  }

  const size = 560;
  const outerRadius = size * 0.38;
  const innerRadius = outerRadius - 18;

  container.innerHTML = "";
  const svg = d3
    .select(container)
    .append("svg")
    .attr("viewBox", `${-size / 2} ${-size / 2} ${size} ${size}`)
    .style("width", "100%")
    .style("max-width", `${size}px`)
    .style("height", "auto");

  const chord = d3.chord().padAngle(0.04).sortSubgroups(d3.descending);
  const chords = chord(matrix);

  const arc = d3.arc().innerRadius(innerRadius).outerRadius(outerRadius);
  const ribbon = d3.ribbon().radius(innerRadius - 2);

  const ribbons = svg
    .append("g")
    .selectAll("path")
    .data(chords)
    .join("path")
    .attr("d", ribbon)
    .attr("fill", (d) => CONTINENT_COLORS[nodes[d.source.index].continent_code] || "#38bdf8")
    .attr("fill-opacity", 0.52)
    .attr("stroke", "none")
    .style("transition", "fill-opacity 0.15s ease")
    .on("mousemove", (event, d) => {
      const a = nodes[d.source.index];
      const b = nodes[d.target.index];
      showTooltip(
        `<strong>${escapeHtml(a.name)} ↔ ${escapeHtml(b.name)}</strong>
         <div><span class="mono">${d.source.value}</span> shared articles</div>`,
        event
      );
    })
    .on("mouseleave", hideTooltip);

  const group = svg.append("g").selectAll("g").data(chords.groups).join("g");

  group
    .append("path")
    .attr("d", arc)
    .attr("fill", (d) => CONTINENT_COLORS[nodes[d.index].continent_code] || "#38bdf8")
    .style("cursor", "pointer")
    .on("mousemove", (event, d) => {
      const node = nodes[d.index];
      ribbons.attr("fill-opacity", (r) =>
        r.source.index === d.index || r.target.index === d.index ? 0.85 : 0.08
      );
      showTooltip(
        `<strong>${escapeHtml(node.name)}</strong>
         <div>${node.continent}</div>
         <div><span class="mono">${d.value}</span> bilateral co-mentions</div>`,
        event
      );
    })
    .on("mouseleave", () => {
      ribbons.attr("fill-opacity", 0.52);
      hideTooltip();
    })
    .on("click", (_, d) => {
      hideTooltip();
      callbacks.onInspectCountry(nodes[d.index].iso3);
    });

  group
    .append("text")
    .each((d) => {
      d.angle = (d.startAngle + d.endAngle) / 2;
    })
    .attr("dy", "0.35em")
    .attr("transform", (d) => {
      const deg = (d.angle * 180) / Math.PI - 90;
      const flip = d.angle > Math.PI ? "rotate(180)" : "";
      return `rotate(${deg}) translate(${outerRadius + 10}) ${flip}`;
    })
    .attr("text-anchor", (d) => (d.angle > Math.PI ? "end" : "start"))
    .attr("fill", "var(--text)")
    .style("font-size", "11px")
    .style("font-weight", "500")
    .style("cursor", "pointer")
    .text((d) => nodes[d.index].name)
    .on("click", (_, d) => callbacks.onInspectCountry(nodes[d.index].iso3));

  // Side list of strongest bilateral pairs
  pairsEl.innerHTML = edges
    .slice(0, 24)
    .map(
      (e) => `
      <div class="pair-row">
        <span class="pair-names">${escapeHtml(nameByIso.get(e.source) || e.source)} ↔ ${escapeHtml(nameByIso.get(e.target) || e.target)}</span>
        <span class="pair-count mono">${e.count} shared · ${(e.strength * 100).toFixed(0)}%</span>
      </div>
    `
    )
    .join("");
}

import { CONTINENT_COLORS, escapeHtml, hideTooltip, showTooltip } from "../data.js?v=2026.4";

export function renderNetwork(state, callbacks) {
  const container = document.getElementById("network-container");
  const pairsEl = document.getElementById("network-pairs");
  const { network } = state.data;

  const rawNodes = (network.nodes || []).slice(0, 24);
  const nodeByIso = new Map(rawNodes.map((n) => [n.iso3, n]));
  const rawEdges = (network.edges || [])
    .filter((e) => nodeByIso.has(e.source) && nodeByIso.has(e.target) && e.source !== e.target)
    .slice(0, 42);

  if (!rawNodes.length || !rawEdges.length) {
    container.innerHTML = `<div class="empty-state">Not enough shared country articles yet to build a co-occurrence flow.</div>`;
    pairsEl.innerHTML = "";
    return;
  }

  // Compute total degree per node so higher-prominence hubs sit on the Left column
  const degree = new Map();
  for (const e of rawEdges) {
    degree.set(e.source, (degree.get(e.source) || 0) + e.count);
    degree.set(e.target, (degree.get(e.target) || 0) + e.count);
  }

  const rankValue = (iso) => {
    const n = nodeByIso.get(iso);
    return (degree.get(iso) || 0) * 1000 + (n?.score || 0);
  };

  // Orient each undirected pair: higher-prominence country -> Left, partner -> Right
  const links = rawEdges.map((e, i) => {
    const srcHigher = rankValue(e.source) >= rankValue(e.target);
    const left = srcHigher ? e.source : e.target;
    const right = srcHigher ? e.target : e.source;
    return {
      id: `link-${i}`,
      left,
      right,
      count: e.count,
      strength: e.strength,
    };
  });

  // Left column nodes sorted by total outgoing shared articles descending
  const leftTotals = new Map();
  const rightTotals = new Map();
  for (const l of links) {
    leftTotals.set(l.left, (leftTotals.get(l.left) || 0) + l.count);
    rightTotals.set(l.right, (rightTotals.get(l.right) || 0) + l.count);
  }

  const leftIsos = [...leftTotals.keys()].sort(
    (a, b) => (leftTotals.get(b) || 0) - (leftTotals.get(a) || 0)
  );
  const leftIndex = new Map(leftIsos.map((iso, i) => [iso, i]));

  // Order Right column nodes by weighted barycenter of their Left neighbors to minimize crossings
  const rightBarycenter = new Map();
  for (const iso of rightTotals.keys()) {
    let wSum = 0;
    let total = 0;
    for (const l of links) {
      if (l.right === iso) {
        wSum += (leftIndex.get(l.left) || 0) * l.count;
        total += l.count;
      }
    }
    rightBarycenter.set(iso, total > 0 ? wSum / total : 0);
  }

  const rightIsos = [...rightTotals.keys()].sort((a, b) => {
    const diff = (rightBarycenter.get(a) || 0) - (rightBarycenter.get(b) || 0);
    if (Math.abs(diff) > 0.05) return diff;
    return (rightTotals.get(b) || 0) - (rightTotals.get(a) || 0);
  });
  const rightIndex = new Map(rightIsos.map((iso, i) => [iso, i]));

  // Layout geometry
  const width = 760;
  const margin = { top: 34, right: 162, bottom: 20, left: 162 };
  const barW = 14;
  const nodePad = 8;
  const minBarH = 16;
  const totalFlow = links.reduce((acc, l) => acc + l.count, 0);

  const maxRows = Math.max(leftIsos.length, rightIsos.length);
  const innerH = Math.max(520, maxRows * 30);
  const height = innerH + margin.top + margin.bottom;

  function layoutColumn(isos, totalsMap) {
    const gapsTotal = Math.max(0, isos.length - 1) * nodePad;
    const availH = Math.max(120, innerH - gapsTotal);
    const rawHeights = isos.map((iso) =>
      Math.max(minBarH, ((totalsMap.get(iso) || 1) / totalFlow) * availH)
    );
    const sumRaw = rawHeights.reduce((a, b) => a + b, 0);
    const scale = sumRaw > availH ? availH / sumRaw : 1;
    const heights = rawHeights.map((h) => h * scale);
    const usedH = heights.reduce((a, b) => a + b, 0) + gapsTotal;
    let y = margin.top + Math.max(0, (innerH - usedH) / 2);

    const map = new Map();
    isos.forEach((iso, idx) => {
      const h = heights[idx];
      map.set(iso, {
        iso,
        node: nodeByIso.get(iso),
        y0: y,
        y1: y + h,
        h,
        total: totalsMap.get(iso) || 0,
        cursor: y,
      });
      y += h + nodePad;
    });
    return map;
  }

  const leftLayout = layoutColumn(leftIsos, leftTotals);
  const rightLayout = layoutColumn(rightIsos, rightTotals);

  // Stack ribbons cleanly within each bar in partner-order so bands never cross at endpoints
  const sortedForLeft = [...links].sort(
    (a, b) => (rightIndex.get(a.right) || 0) - (rightIndex.get(b.right) || 0)
  );
  for (const l of sortedForLeft) {
    const box = leftLayout.get(l.left);
    const thickness = Math.max(1.5, (l.count / box.total) * box.h);
    l.ly0 = box.cursor;
    l.ly1 = Math.min(box.y1, box.cursor + thickness);
    box.cursor += thickness;
  }

  const sortedForRight = [...links].sort(
    (a, b) => (leftIndex.get(a.left) || 0) - (leftIndex.get(b.left) || 0)
  );
  for (const l of sortedForRight) {
    const box = rightLayout.get(l.right);
    const thickness = Math.max(1.5, (l.count / box.total) * box.h);
    l.ry0 = box.cursor;
    l.ry1 = Math.min(box.y1, box.cursor + thickness);
    box.cursor += thickness;
  }

  const xLeftBar = margin.left;
  const xRightBar = width - margin.right - barW;
  const x0 = xLeftBar + barW + 1;
  const x1 = xRightBar - 1;
  const cx = (x0 + x1) / 2;

  const ribbonPath = (l) =>
    `M ${x0},${l.ly0} C ${cx},${l.ly0} ${cx},${l.ry0} ${x1},${l.ry0} ` +
    `L ${x1},${l.ry1} C ${cx},${l.ry1} ${cx},${l.ly1} ${x0},${l.ly1} Z`;

  const nodeColor = (iso) =>
    CONTINENT_COLORS[nodeByIso.get(iso)?.continent_code] || "#38bdf8";

  container.innerHTML = "";
  const svg = d3
    .select(container)
    .append("svg")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .style("width", "100%")
    .style("max-width", `${width}px`)
    .style("height", "auto");

  // Column headers
  svg
    .append("text")
    .attr("x", xLeftBar + barW)
    .attr("y", 18)
    .attr("text-anchor", "end")
    .attr("fill", "var(--text-faint)")
    .style("font-size", "10.5px")
    .style("font-weight", "700")
    .style("letter-spacing", "0.08em")
    .text("PRIMARY HUB");

  svg
    .append("text")
    .attr("x", xRightBar)
    .attr("y", 18)
    .attr("text-anchor", "start")
    .attr("fill", "var(--text-faint)")
    .style("font-size", "10.5px")
    .style("font-weight", "700")
    .style("letter-spacing", "0.08em")
    .text("CO-MENTIONED WITH");

  // Horizontal gradients per ribbon
  const defs = svg.append("defs");
  for (const l of links) {
    const grad = defs
      .append("linearGradient")
      .attr("id", `grad-${l.id}`)
      .attr("gradientUnits", "userSpaceOnUse")
      .attr("x1", x0)
      .attr("x2", x1);
    grad.append("stop").attr("offset", "0%").attr("stop-color", nodeColor(l.left));
    grad.append("stop").attr("offset", "100%").attr("stop-color", nodeColor(l.right));
  }

  // Draw ribbons (largest on bottom, smaller crisp bands readable above)
  const ribbonEls = svg
    .append("g")
    .selectAll("path.flow-ribbon")
    .data(links)
    .join("path")
    .attr("class", "flow-ribbon")
    .attr("d", ribbonPath)
    .attr("fill", (l) => `url(#grad-${l.id})`)
    .attr("fill-opacity", 0.34)
    .style("cursor", "pointer")
    .style("transition", "fill-opacity 0.15s ease")
    .on("mousemove", (event, l) => {
      highlightLink(l);
      const a = nodeByIso.get(l.left)?.name || l.left;
      const b = nodeByIso.get(l.right)?.name || l.right;
      showTooltip(
        `<strong>${escapeHtml(a)} ↔ ${escapeHtml(b)}</strong>
         <div><span class="mono">${l.count}</span> shared articles</div>
         <div>Co-occurrence strength: <span class="mono">${(l.strength * 100).toFixed(0)}%</span></div>`,
        event
      );
    })
    .on("mouseleave", () => {
      resetHighlight();
      hideTooltip();
    })
    .on("click", (_, l) => {
      hideTooltip();
      callbacks.onInspectCountry(l.left);
    });

  function highlightCountry(iso) {
    ribbonEls.attr("fill-opacity", (l) => (l.left === iso || l.right === iso ? 0.85 : 0.06));
  }

  function highlightLink(target) {
    ribbonEls.attr("fill-opacity", (l) => (l.id === target.id ? 0.9 : 0.07));
  }

  function resetHighlight() {
    ribbonEls.attr("fill-opacity", 0.34);
  }

  function drawColumnBars(layoutMap, xPos, isLeft) {
    const items = [...layoutMap.values()];
    const g = svg.append("g").selectAll("g").data(items).join("g").style("cursor", "pointer");

    g.append("rect")
      .attr("x", xPos)
      .attr("y", (d) => d.y0)
      .attr("width", barW)
      .attr("height", (d) => d.h)
      .attr("rx", 3)
      .attr("fill", (d) => nodeColor(d.iso));

    g.append("text")
      .attr("x", isLeft ? xPos - 10 : xPos + barW + 10)
      .attr("y", (d) => (d.y0 + d.y1) / 2)
      .attr("dy", "0.35em")
      .attr("text-anchor", isLeft ? "end" : "start")
      .attr("fill", "var(--text)")
      .style("font-size", "12px")
      .style("font-weight", "600")
      .text((d) => {
        const name = d.node?.name || d.iso;
        return name.length > 20 ? `${name.slice(0, 19)}…` : name;
      });

    g.on("mousemove", (event, d) => {
      highlightCountry(d.iso);
      const totalCo = degree.get(d.iso) || d.total;
      showTooltip(
        `<strong>${escapeHtml(d.node?.name || d.iso)}</strong>
         <div>${escapeHtml(d.node?.continent || "")}</div>
         <div><span class="mono">${totalCo}</span> bilateral co-mentions</div>`,
        event
      );
    })
      .on("mouseleave", () => {
        resetHighlight();
        hideTooltip();
      })
      .on("click", (_, d) => {
        hideTooltip();
        callbacks.onInspectCountry(d.iso);
      });
  }

  drawColumnBars(leftLayout, xLeftBar, true);
  drawColumnBars(rightLayout, xRightBar, false);

  // Interactive side list of strongest bilateral pairs (hover highlights ribbon!)
  pairsEl.innerHTML = links
    .slice(0, 24)
    .map(
      (l) => `
      <div class="pair-row" data-link-id="${escapeHtml(l.id)}" data-iso="${escapeHtml(l.left)}" role="button" tabindex="0">
        <span class="pair-names">${escapeHtml(nodeByIso.get(l.left)?.name || l.left)} ↔ ${escapeHtml(nodeByIso.get(l.right)?.name || l.right)}</span>
        <span class="pair-count mono">${l.count} shared · ${(l.strength * 100).toFixed(0)}%</span>
      </div>
    `
    )
    .join("");

  pairsEl.querySelectorAll(".pair-row").forEach((row) => {
    const linkObj = links.find((l) => l.id === row.dataset.linkId);
    if (!linkObj) return;
    row.style.cursor = "pointer";
    row.addEventListener("mouseenter", () => highlightLink(linkObj));
    row.addEventListener("mouseleave", resetHighlight);
    row.addEventListener("click", () => callbacks.onInspectCountry(linkObj.left));
  });
}

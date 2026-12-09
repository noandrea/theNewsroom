import { CONTINENT_COLORS, escapeHtml, hideTooltip, showTooltip } from "../data.js?v=2026.4";

export function renderNetwork(state, callbacks) {
  const container = document.getElementById("network-container");
  const pairsEl = document.getElementById("network-pairs");
  const { network } = state.data;

  const rawNodes = (network.nodes || []).slice(0, 18);
  const nodeByIso = new Map(rawNodes.map((n) => [n.iso3, n]));
  const rawEdges = (network.edges || [])
    .filter((e) => nodeByIso.has(e.source) && nodeByIso.has(e.target) && e.source !== e.target)
    .slice(0, 50);

  if (!rawNodes.length || !rawEdges.length) {
    container.innerHTML = `<div class="empty-state">Not enough shared country articles yet to build a co-occurrence flow.</div>`;
    pairsEl.innerHTML = "";
    return;
  }

  // Compute total bilateral degree per country and sort countries identically on both columns
  const degree = new Map();
  for (const e of rawEdges) {
    degree.set(e.source, (degree.get(e.source) || 0) + e.count);
    degree.set(e.target, (degree.get(e.target) || 0) + e.count);
  }

  const orderedIsos = rawNodes
    .filter((n) => (degree.get(n.iso3) || 0) > 0)
    .sort((a, b) => (degree.get(b.iso3) || 0) - (degree.get(a.iso3) || 0) || (b.score || 0) - (a.score || 0))
    .map((n) => n.iso3);

  const posByIso = new Map(orderedIsos.map((iso, i) => [iso, i]));

  // Build directed visual flows for BOTH directions (A->B and B->A) so hovering ANY country
  // on the left fans out 100% of its co-mentioned partners cleanly to the right column.
  // In resting state we only show one ribbon per undirected pair (top->bottom) to avoid clutter.
  const allFlows = [];
  rawEdges.forEach((e, idx) => {
    const aHigher = (posByIso.get(e.source) ?? 999) < (posByIso.get(e.target) ?? 999);
    const primaryLeft = aHigher ? e.source : e.target;
    const primaryRight = aHigher ? e.target : e.source;

    allFlows.push({
      id: `f-${idx}-a`,
      pairId: `p-${idx}`,
      left: primaryLeft,
      right: primaryRight,
      count: e.count,
      strength: e.strength,
      isPrimary: true,
    });
    allFlows.push({
      id: `f-${idx}-b`,
      pairId: `p-${idx}`,
      left: primaryRight,
      right: primaryLeft,
      count: e.count,
      strength: e.strength,
      isPrimary: false,
    });
  });

  // Layout identical left and right columns
  const width = 760;
  const margin = { top: 34, right: 175, bottom: 20, left: 165 };
  const barW = 14;
  const nodePad = 8;
  const minBarH = 18;

  const innerH = Math.max(520, orderedIsos.length * 32);
  const height = innerH + margin.top + margin.bottom;

  const totalDegree = orderedIsos.reduce((acc, iso) => acc + (degree.get(iso) || 0), 0) || 1;
  const gapsTotal = Math.max(0, orderedIsos.length - 1) * nodePad;
  const availH = Math.max(120, innerH - gapsTotal);

  const rawHeights = orderedIsos.map((iso) =>
    Math.max(minBarH, ((degree.get(iso) || 1) / totalDegree) * availH)
  );
  const sumRaw = rawHeights.reduce((a, b) => a + b, 0);
  const scale = sumRaw > availH ? availH / sumRaw : 1;
  const heights = rawHeights.map((h) => h * scale);
  const usedH = heights.reduce((a, b) => a + b, 0) + gapsTotal;

  let yCursor = margin.top + Math.max(0, (innerH - usedH) / 2);
  const boxes = new Map();
  orderedIsos.forEach((iso, idx) => {
    const h = heights[idx];
    boxes.set(iso, {
      iso,
      node: nodeByIso.get(iso),
      y0: yCursor,
      y1: yCursor + h,
      h,
      total: degree.get(iso) || 1,
      leftCursor: yCursor,
      rightCursor: yCursor,
    });
    yCursor += h + nodePad;
  });

  // Stack outgoing ribbons inside each Left bar ordered by Right partner's Y position
  const byLeft = [...allFlows].sort((a, b) => (posByIso.get(a.right) ?? 0) - (posByIso.get(b.right) ?? 0));
  for (const f of byLeft) {
    const box = boxes.get(f.left);
    const t = Math.max(1.5, (f.count / box.total) * box.h);
    f.ly0 = box.leftCursor;
    f.ly1 = Math.min(box.y1, box.leftCursor + t);
    box.leftCursor += t;
  }

  // Stack incoming ribbons inside each Right bar ordered by Left source's Y position
  const byRight = [...allFlows].sort((a, b) => (posByIso.get(a.left) ?? 0) - (posByIso.get(b.left) ?? 0));
  for (const f of byRight) {
    const box = boxes.get(f.right);
    const t = Math.max(1.5, (f.count / box.total) * box.h);
    f.ry0 = box.rightCursor;
    f.ry1 = Math.min(box.y1, box.rightCursor + t);
    box.rightCursor += t;
  }

  const xLeftBar = margin.left;
  const xRightBar = width - margin.right - barW;
  const x0 = xLeftBar + barW + 1;
  const x1 = xRightBar - 1;
  const cx = (x0 + x1) / 2;

  const ribbonPath = (f) =>
    `M ${x0},${f.ly0} C ${cx},${f.ly0} ${cx},${f.ry0} ${x1},${f.ry0} ` +
    `L ${x1},${f.ry1} C ${cx},${f.ry1} ${cx},${f.ly1} ${x0},${f.ly1} Z`;

  const nodeColor = (iso) => CONTINENT_COLORS[nodeByIso.get(iso)?.continent_code] || "#38bdf8";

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
    .text("HOVER A COUNTRY");

  svg
    .append("text")
    .attr("x", xRightBar)
    .attr("y", 18)
    .attr("text-anchor", "start")
    .attr("fill", "var(--text-faint)")
    .style("font-size", "10.5px")
    .style("font-weight", "700")
    .style("letter-spacing", "0.08em")
    .text("MENTIONED TOGETHER WITH");

  // Horizontal gradients per flow
  const defs = svg.append("defs");
  for (const f of allFlows) {
    const grad = defs
      .append("linearGradient")
      .attr("id", `grad-${f.id}`)
      .attr("gradientUnits", "userSpaceOnUse")
      .attr("x1", x0)
      .attr("x2", x1);
    grad.append("stop").attr("offset", "0%").attr("stop-color", nodeColor(f.left));
    grad.append("stop").attr("offset", "100%").attr("stop-color", nodeColor(f.right));
  }

  // Draw ribbons: resting state displays each undirected pair once (isPrimary) cleanly
  const ribbonEls = svg
    .append("g")
    .selectAll("path.flow-ribbon")
    .data(allFlows)
    .join("path")
    .attr("class", "flow-ribbon")
    .attr("d", ribbonPath)
    .attr("fill", (f) => `url(#grad-${f.id})`)
    .attr("fill-opacity", (f) => (f.isPrimary ? 0.24 : 0))
    .style("pointer-events", (f) => (f.isPrimary ? "auto" : "none"))
    .style("cursor", "pointer")
    .style("transition", "fill-opacity 0.14s ease")
    .on("mousemove", (event, f) => {
      highlightPair(f.pairId);
      const a = nodeByIso.get(f.left)?.name || f.left;
      const b = nodeByIso.get(f.right)?.name || f.right;
      showTooltip(
        `<strong>${escapeHtml(a)} ↔ ${escapeHtml(b)}</strong>
         <div><span class="mono">${f.count}</span> shared articles</div>
         <div>Co-occurrence: <span class="mono">${(f.strength * 100).toFixed(0)}%</span></div>`,
        event
      );
    })
    .on("mouseleave", () => {
      resetHighlight();
      hideTooltip();
    })
    .on("click", (_, f) => {
      hideTooltip();
      callbacks.onInspectCountry(f.left);
    });

  // Left & Right columns (mirrored order)
  const items = orderedIsos.map((iso) => boxes.get(iso));

  const leftGroups = svg.append("g").selectAll("g").data(items).join("g").style("cursor", "pointer");
  leftGroups
    .append("rect")
    .attr("x", xLeftBar)
    .attr("y", (d) => d.y0)
    .attr("width", barW)
    .attr("height", (d) => d.h)
    .attr("rx", 3)
    .attr("fill", (d) => nodeColor(d.iso));
  leftGroups
    .append("text")
    .attr("x", xLeftBar - 10)
    .attr("y", (d) => (d.y0 + d.y1) / 2)
    .attr("dy", "0.35em")
    .attr("text-anchor", "end")
    .attr("fill", "var(--text)")
    .style("font-size", "12px")
    .style("font-weight", "600")
    .text((d) => {
      const name = d.node?.name || d.iso;
      return name.length > 20 ? `${name.slice(0, 19)}…` : name;
    });

  const rightGroups = svg.append("g").selectAll("g").data(items).join("g").style("cursor", "pointer");
  rightGroups
    .append("rect")
    .attr("x", xRightBar)
    .attr("y", (d) => d.y0)
    .attr("width", barW)
    .attr("height", (d) => d.h)
    .attr("rx", 3)
    .attr("fill", (d) => nodeColor(d.iso));
  const rightLabels = rightGroups
    .append("text")
    .attr("x", xRightBar + barW + 10)
    .attr("y", (d) => (d.y0 + d.y1) / 2)
    .attr("dy", "0.35em")
    .attr("text-anchor", "start")
    .attr("fill", "var(--text)")
    .style("font-size", "12px")
    .style("font-weight", "600")
    .text((d) => {
      const name = d.node?.name || d.iso;
      return name.length > 18 ? `${name.slice(0, 17)}…` : name;
    });

  function highlightCountry(iso) {
    // Fan ALL connections cleanly Left -> Right for the hovered country
    const partnerCounts = new Map();
    for (const f of allFlows) {
      if (f.left === iso) {
        partnerCounts.set(f.right, f.count);
      }
    }
    ribbonEls.attr("fill-opacity", (f) => (f.left === iso ? 0.85 : 0.03));
    leftGroups.attr("opacity", (d) => (d.iso === iso ? 1 : 0.35));
    rightGroups.attr("opacity", (d) => (partnerCounts.has(d.iso) ? 1 : 0.25));
    rightLabels.text((d) => {
      const name = d.node?.name || d.iso;
      const shortName = name.length > 16 ? `${name.slice(0, 15)}…` : name;
      const cnt = partnerCounts.get(d.iso);
      return cnt ? `${shortName} (${cnt})` : shortName;
    });
  }

  function highlightPair(pairId) {
    const primary = allFlows.find((f) => f.pairId === pairId && f.isPrimary);
    ribbonEls.attr("fill-opacity", (f) => (f.pairId === pairId && f.isPrimary ? 0.9 : 0.04));
    if (primary) {
      leftGroups.attr("opacity", (d) => (d.iso === primary.left ? 1 : 0.35));
      rightGroups.attr("opacity", (d) => (d.iso === primary.right ? 1 : 0.35));
    }
  }

  function resetHighlight() {
    ribbonEls.attr("fill-opacity", (f) => (f.isPrimary ? 0.24 : 0));
    leftGroups.attr("opacity", 1);
    rightGroups.attr("opacity", 1);
    rightLabels.text((d) => {
      const name = d.node?.name || d.iso;
      return name.length > 18 ? `${name.slice(0, 17)}…` : name;
    });
  }

  for (const grp of [leftGroups, rightGroups]) {
    grp
      .on("mousemove", (event, d) => {
        highlightCountry(d.iso);
        const totalCo = degree.get(d.iso) || 0;
        const partners = allFlows
          .filter((f) => f.left === d.iso)
          .sort((a, b) => b.count - a.count)
          .slice(0, 4)
          .map((f) => `${nodeByIso.get(f.right)?.name || f.right} (${f.count})`)
          .join(", ");
        showTooltip(
          `<strong>${escapeHtml(d.node?.name || d.iso)}</strong>
           <div><span class="mono">${totalCo}</span> total co-mentions</div>
           ${partners ? `<div style="margin-top:3px;color:var(--text-muted);">Top links: ${escapeHtml(partners)}</div>` : ""}`,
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

  // Interactive side list of strongest bilateral pairs
  const primaryPairs = allFlows.filter((f) => f.isPrimary);
  pairsEl.innerHTML = primaryPairs
    .slice(0, 24)
    .map(
      (f) => `
      <div class="pair-row" data-pair-id="${escapeHtml(f.pairId)}" data-iso="${escapeHtml(f.left)}" role="button" tabindex="0">
        <span class="pair-names">${escapeHtml(nodeByIso.get(f.left)?.name || f.left)} ↔ ${escapeHtml(nodeByIso.get(f.right)?.name || f.right)}</span>
        <span class="pair-count mono">${f.count} shared · ${(f.strength * 100).toFixed(0)}%</span>
      </div>
    `
    )
    .join("");

  pairsEl.querySelectorAll(".pair-row").forEach((row) => {
    row.style.cursor = "pointer";
    row.addEventListener("mouseenter", () => highlightPair(row.dataset.pairId));
    row.addEventListener("mouseleave", resetHighlight);
    row.addEventListener("click", () => callbacks.onInspectCountry(row.dataset.iso));
  });
}

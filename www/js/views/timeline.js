import { CONTINENT_COLORS, escapeHtml, hideTooltip, showTooltip } from "../data.js?v=2026.4";

export function renderTimeline(state, callbacks) {
  const container = document.getElementById("timeline-container");
  const { timeline } = state.data;
  const days = timeline.days || [];
  let series = timeline.countries || [];

  if (state.continent !== "ALL") {
    series = series.filter((s) => s.continent_code === state.continent);
  }

  if (!days.length || !series.length) {
    container.innerHTML = `<div class="empty-state">Not enough timeline data yet. Run the pipeline across multiple days to build trends.</div>`;
    return;
  }

  if (state.timelineMode === "matrix") {
    renderMatrix(container, days, series.slice(0, 30), callbacks);
  } else {
    renderStreamgraph(container, days, series.slice(0, 12), callbacks);
  }
}

function renderStreamgraph(container, days, series, callbacks) {
  container.innerHTML = "";
  const width = Math.max(container.clientWidth || 920, 640);
  const height = 460;
  const margin = { top: 24, right: 150, bottom: 36, left: 48 };

  const keys = series.map((s) => s.iso3);
  const nameByIso = new Map(series.map((s) => [s.iso3, s.name]));

  // Build tabular data per day
  const rows = days.map((day, dIdx) => {
    const obj = { day: new Date(`${day}T00:00:00Z`), dayStr: day };
    for (const s of series) {
      obj[s.iso3] = s.points[dIdx]?.score || 0;
    }
    return obj;
  });

  // If only 1 day exists, fall back to a clean bar chart so D3 area isn't collapsed
  if (rows.length === 1) {
    renderSingleDayBars(container, days[0], series, callbacks);
    return;
  }

  const stack = d3
    .stack()
    .keys(keys)
    .offset(d3.stackOffsetWiggle)
    .order(d3.stackOrderInsideOut);

  const layers = stack(rows);
  const x = d3
    .scaleUtc()
    .domain(d3.extent(rows, (d) => d.day))
    .range([margin.left, width - margin.right]);

  const y = d3
    .scaleLinear()
    .domain([
      d3.min(layers, (l) => d3.min(l, (d) => d[0])),
      d3.max(layers, (l) => d3.max(l, (d) => d[1])),
    ])
    .range([height - margin.bottom, margin.top]);

  const palette = d3.scaleOrdinal(keys, d3.schemeTableau10.concat(["#f472b6", "#a78bfa"]));

  const area = d3
    .area()
    .curve(d3.curveCatmullRom.alpha(0.5))
    .x((d) => x(d.data.day))
    .y0((d) => y(d[0]))
    .y1((d) => y(d[1]));

  const svg = d3
    .select(container)
    .append("svg")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .style("width", "100%")
    .style("height", "auto");

  const paths = svg
    .append("g")
    .selectAll("path")
    .data(layers)
    .join("path")
    .attr("d", area)
    .attr("fill", (d) => palette(d.key))
    .attr("fill-opacity", 0.85)
    .style("cursor", "pointer")
    .on("mousemove", (event, layer) => {
      paths.attr("fill-opacity", (d) => (d.key === layer.key ? 1 : 0.25));
      const [mx] = d3.pointer(event);
      const hoveredDate = x.invert(mx);
      const bisect = d3.bisector((d) => d.day).center;
      const idx = Math.max(0, Math.min(rows.length - 1, bisect(rows, hoveredDate)));
      const dayRow = rows[idx];
      const val = dayRow[layer.key] || 0;
      showTooltip(
        `<strong>${escapeHtml(nameByIso.get(layer.key) || layer.key)}</strong>
         <div class="mono">${dayRow.dayStr}</div>
         <div>Daily Score: <span class="mono">${val.toFixed(2)}</span></div>`,
        event
      );
    })
    .on("mouseleave", () => {
      paths.attr("fill-opacity", 0.85);
      hideTooltip();
    })
    .on("click", (_, layer) => {
      hideTooltip();
      callbacks.onInspectCountry(layer.key);
    });

  svg
    .append("g")
    .attr("transform", `translate(0,${height - margin.bottom})`)
    .call(d3.axisBottom(x).ticks(Math.min(days.length, 8)).tickFormat(d3.utcFormat("%b %d")))
    .call((g) => g.select(".domain").attr("stroke-opacity", 0.2))
    .call((g) => g.selectAll("text").attr("fill", "var(--text-muted)").style("font-size", "11px"));

  // Legend
  const legend = svg
    .append("g")
    .attr("transform", `translate(${width - margin.right + 16}, ${margin.top})`);

  keys.forEach((iso, i) => {
    const row = legend
      .append("g")
      .attr("transform", `translate(0, ${i * 22})`)
      .style("cursor", "pointer")
      .on("click", () => callbacks.onInspectCountry(iso));
    row.append("rect").attr("width", 11).attr("height", 11).attr("rx", 3).attr("fill", palette(iso));
    row
      .append("text")
      .attr("x", 18)
      .attr("y", 9)
      .attr("fill", "var(--text)")
      .style("font-size", "11.5px")
      .text(nameByIso.get(iso) || iso);
  });
}

function renderSingleDayBars(container, dayStr, series, callbacks) {
  const width = Math.max(container.clientWidth || 860, 560);
  const height = 420;
  const margin = { top: 24, right: 24, bottom: 42, left: 140 };

  const items = series
    .map((s) => ({
      iso3: s.iso3,
      name: s.name,
      continent_code: s.continent_code,
      score: s.points[0]?.score || 0,
    }))
    .sort((a, b) => b.score - a.score);

  const y = d3.scaleBand().domain(items.map((d) => d.name)).range([margin.top, height - margin.bottom]).padding(0.22);
  const x = d3.scaleLinear().domain([0, d3.max(items, (d) => d.score) || 1]).range([margin.left, width - margin.right]);

  const svg = d3.select(container).append("svg").attr("viewBox", `0 0 ${width} ${height}`).style("width", "100%");
  svg
    .selectAll("rect")
    .data(items)
    .join("rect")
    .attr("x", margin.left)
    .attr("y", (d) => y(d.name))
    .attr("width", (d) => Math.max(2, x(d.score) - margin.left))
    .attr("height", y.bandwidth())
    .attr("rx", 4)
    .attr("fill", (d) => CONTINENT_COLORS[d.continent_code] || "#38bdf8")
    .style("cursor", "pointer")
    .on("click", (_, d) => callbacks.onInspectCountry(d.iso3));

  svg.append("g").attr("transform", `translate(${margin.left},0)`).call(d3.axisLeft(y)).selectAll("text").attr("fill", "var(--text)").style("font-size", "12px");
  svg.append("g").attr("transform", `translate(0,${height - margin.bottom})`).call(d3.axisBottom(x).ticks(6)).selectAll("text").attr("fill", "var(--text-muted)");
  svg.append("text").attr("x", margin.left).attr("y", 14).attr("fill", "var(--text-muted)").style("font-size", "11px").text(`Single-day snapshot (${dayStr})`);
}

function renderMatrix(container, days, series, callbacks) {
  container.innerHTML = "";
  const cellW = Math.max(26, Math.min(46, Math.floor((960 - 170) / Math.max(days.length, 1))));
  const cellH = 22;
  const margin = { top: 68, right: 20, bottom: 20, left: 165 };
  const width = margin.left + days.length * cellW + margin.right;
  const height = margin.top + series.length * cellH + margin.bottom;

  const maxScore = d3.max(series, (s) => d3.max(s.points, (p) => p.score)) || 1;
  const color = d3.scaleSequential(d3.interpolateYlGnBu).domain([0, Math.log1p(maxScore)]);
  const isDark = document.documentElement.getAttribute("data-theme") !== "light";

  const svg = d3
    .select(container)
    .append("svg")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .style("width", "100%")
    .style("max-width", `${Math.max(width, 720)}px`);

  // Column date labels
  svg
    .append("g")
    .selectAll("text")
    .data(days)
    .join("text")
    .attr("transform", (_, i) => `translate(${margin.left + i * cellW + cellW / 2}, ${margin.top - 8}) rotate(-45)`)
    .attr("text-anchor", "start")
    .attr("fill", "var(--text-muted)")
    .style("font-size", "10.5px")
    .text((d) => d.slice(5));

  // Rows
  series.forEach((country, rIdx) => {
    const yPos = margin.top + rIdx * cellH;
    svg
      .append("text")
      .attr("x", margin.left - 10)
      .attr("y", yPos + cellH / 2 + 4)
      .attr("text-anchor", "end")
      .attr("fill", "var(--text)")
      .style("font-size", "11.5px")
      .style("cursor", "pointer")
      .text(country.name)
      .on("click", () => callbacks.onInspectCountry(country.iso3));

    country.points.forEach((pt, cIdx) => {
      svg
        .append("rect")
        .attr("x", margin.left + cIdx * cellW + 1.5)
        .attr("y", yPos + 1.5)
        .attr("width", cellW - 3)
        .attr("height", cellH - 3)
        .attr("rx", 3)
        .attr("fill", pt.score > 0 ? color(Math.log1p(pt.score)) : isDark ? "#151b29" : "#edf2f7")
        .style("cursor", pt.score > 0 ? "pointer" : "default")
        .on("mousemove", (event) => {
          showTooltip(
            `<strong>${escapeHtml(country.name)} · ${pt.day}</strong>
             <div>Score: <span class="mono">${pt.score.toFixed(2)}</span></div>
             <div>${pt.articles} articles · ${pt.publishers} publishers</div>`,
            event
          );
        })
        .on("mouseleave", hideTooltip)
        .on("click", () => {
          if (pt.score > 0) {
            hideTooltip();
            if (callbacks.onInspectCountryAtDay) {
              callbacks.onInspectCountryAtDay(country.iso3, pt.day);
            } else {
              callbacks.onInspectCountry(country.iso3);
            }
          }
        });
    });
  });
}

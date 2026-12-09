# The Newsroom

> ~~It is too complicated to know the world.~~
> **Which country is in the global spotlight?**

**The Newsroom** is an open-source global news spotlight tracker. It aggregates RSS feeds from 60 international news outlets across every inhabited continent, extracts full article text, identifies substantive country mentions, calculates a publisher-balanced **Spotlight Score**, and renders a zero-build interactive D3 v7 web interface.

---

## Architecture

```mermaid
flowchart LR
    Feeds["feeds.json (60 worldwide RSS feeds)"] --> Fetch["Async RSS Fetcher (httpx + feedparser)"]
    Fetch --> Extract["Async Text Extractor (trafilatura + RSS fallback)"]
    Extract --> DB["SQLite (WAL mode)"]
    Countries["countries.json (250 countries + aliases + stop-phrases)"] --> Match["Country Matcher (longest-match-first regex)"]
    DB --> Match
    Match --> Score["2026 Spotlight Scoring Engine"]
    Score --> Export["Static JSON Export (www/data/*.json)"]
    Export --> UI["Zero-Build Web UI (ES Modules + D3 v7)"]
```

- **Zero external infrastructure**: Uses Python's built-in `sqlite3` (WAL mode) and exports plain JSON files. Runs locally, on a small VPS via `cron`, or in GitHub Actions + GitHub Pages / S3.
- **No frontend build step**: Pure HTML5, CSS3, ES Modules, and D3 v7 loaded cleanly in any modern browser.

---

## Quick Start

**Requirements**: Python 3.11+

```bash
# 1. Create a virtual environment and install dependencies
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"

# 2. Run the full ETL & static JSON export pipeline
.venv/bin/thenewsroom run

# 3. Serve the web UI locally at http://127.0.0.1:8080
.venv/bin/thenewsroom serve
```

Or with `make`:

```bash
make setup
make run
make serve
```

> **Tip (fast dry run):** Use `.venv/bin/thenewsroom run --rss-only` to skip downloading full article HTML and score directly from RSS titles + summaries in ~5 seconds.

---

## CLI Reference

All commands accept `--db <path>` (default: `newsroom.db`) and `--debug`.

| Command | Description |
| --- | --- |
| `thenewsroom import [-f feeds.json]` | Seed the 250-country table and upsert RSS feeds from `feeds.json` |
| `thenewsroom fetch [--max-entries 30] [--max-age-days 14] [--force]` | Concurrently fetch new entries from active feeds (ETag / `Last-Modified` aware, strips tracking query params) |
| `thenewsroom extract [--limit N] [--rss-only]` | Concurrently extract article text with `trafilatura`, falling back gracefully to cleaned RSS summaries on paywalls/blocks |
| `thenewsroom analyze [--reanalyze]` | Match countries against titles and bodies and write per-country relevance metrics (`--reanalyze` re-scores all stored articles) |
| `thenewsroom export [-o www/data] [--rebuild-archive]` | Generate static JSON datasets plus per-day `archive/YYYY-MM-DD.json` Time Machine snapshots |
| `thenewsroom run` | Execute the full pipeline end-to-end (`import → fetch → extract → analyze → export`) |
| `thenewsroom stats` | Print database counts and the current 7-day Top 15 Spotlight ranking |
| `thenewsroom serve [--dir www] [--host 127.0.0.1] [--port 8080]` | Start a local static HTTP server for the web UI |

You can also invoke `./thenewsroom.py <command>` directly.

---

## Worldwide News Sources

`feeds.json` ships with **60 verified English-language feeds** from **58 independent publishers**, balanced across regions (67% non-Western/global, only 10% North America):

| Region | Sources |
| --- | --- |
| **Global / Multilateral (2)** | UN News, Global Voices |
| **North America (6)** | New York Times World, NPR World, Washington Post World, PBS NewsHour World, Christian Science Monitor World, Global News World (CA) |
| **Latin America (5)** | MercoPress, Rio Times, Latin America Reports, Argentina Reports, BBC Latin America |
| **Europe (14)** | BBC World, The Guardian World, Deutsche Welle World, France 24, Euronews, Politico Europe, El País English, RTÉ World, Balkan Insight, Kyiv Post, Meduza English, Notes from Poland, ERR News Estonia, Yle News English |
| **Middle East (7)** | Al Jazeera, The National UAE, Jerusalem Post, Daily Sabah World, Middle East Eye, The New Arab, Al-Monitor |
| **Africa (8)** | Africanews, AllAfrica, The Africa Report, Daily Maverick, Premium Times Nigeria, Egypt Independent, Dabanga Sudan, BBC Africa |
| **Asia (15)** | South China Morning Post, Channel NewsAsia World, The Straits Times World, The Hindu International, Hindustan Times World, Japan Times, The Diplomat, Korea Times World, Bangkok Post World, Antara News Indonesia, VNExpress International, Rappler World, Dawn, Astana Times, OC Media |
| **Oceania (3)** | Sydney Morning Herald World, SBS News World, RNZ Pacific |

### Adding or Editing Feeds

Add entries to `feeds.json` and run `thenewsroom import` (or `thenewsroom run`):

```json
{
  "name": "Example World Desk",
  "publisher": "example-news",
  "url": "https://example.com/world/rss.xml",
  "region": "EU",
  "origin_country": "DEU",
  "lang": "en",
  "topic": "world",
  "active": true
}
```

- `publisher`: Normalized identifier used to deduplicate multiple regional desks from the same network (e.g., `BBC World` and `BBC Africa` both share `"publisher": "bbc"` so they never double-count as two independent sources).
- `region`: One of `INTL`, `NA`, `SA`, `EU`, `ME`, `AF`, `AS`, `OC`.
- `origin_country`: ISO3 country code of the outlet's home country (or `"INTL"`).

---

## 2026 Country Matching & Spotlight Math

### 1. Country Extraction (`newsroom/matcher.py`)

Each article is scanned with a single-pass, **longest-match-first** regex compiled from `newsroom/data/countries.json` (250 countries/territories, modern 2026 names & capitals such as *Türkiye*, *Kyiv*, *Eswatini*, *North Macedonia*, *Czechia*, demonyms, and major cities):

- **No substring double-counting**: Longer names consume spans first (`Papua New Guinea` never double-counts `Guinea`; `South Sudan` never double-counts `Sudan`).
- **Punctuation-safe & case-sensitive boundaries**: Correctly matches `U.S.` and `U.K.`, ignores lowercase `us`, `turkey`, `china`, and guards against 2-letter acronyms in ALL-CAPS headlines.
- **Stop-phrase filtering**: 77 curated stop-phrases prevent false positives from places, people, and publication bylines (*New Jersey*, *Washington Post*, *Latin America*, *South China Morning Post*, *Georgia Tech*, *Michael Jordan*, etc.).
- **Per-country title isolation**: Tracks `in_title`, `title_mentions`, and `body_mentions` independently for every country.

### 2. Per-Article Contribution

Headline mentions carry **3× weight** over body mentions:

$$w_c = 3 t_c + b_c, \qquad f_c = \frac{w_c}{\sum_{k} w_k}$$

A country is considered **substantively covered** in an article if it appears in the headline ($t_c \ge 1$), has focus share $f_c \ge 0.20$, or has $\ge 2$ mentions with $f_c \ge 0.12$.

Its weighted article contribution is:

$$a_{i,c} = f_c \cdot \bigl(1 + 0.5 \cdot \mathbb{1}[t_c > 0]\bigr) \cdot \delta_{\text{origin}}$$

where $\delta_{\text{origin}} = 0.65$ when an outlet reports on its own home country (`origin_country == c`) and $1.0$ for cross-border international reporting.

### 3. Daily Spotlight Score (`newsroom/scoring.py`)

For country $c$ on day $d$:

$$\text{score}(c, d) = \ln(1 + A_{c,d}) \cdot \bigl(1 + \ln(1 + S_{c,d})\bigr) \cdot \bigl(1 + 0.25 \cdot \max(0, R_{c,d} - 1)\bigr)$$

- $A_{c,d} = \sum_i a_{i,c}$ — relevance-weighted article volume (sublinear $\ln(1+A)$ prevents high-volume domestic feeds from linearly dominating)
- $S_{c,d}$ — count of distinct independent **publishers** (never truncates single-source countries to zero)
- $R_{c,d}$ — count of distinct **world regions** covering the country that day (+25% breadth bonus per additional region)

### 4. Multi-Day Windows & Co-occurrence

- **`24h` (`1d`)**: Most recent active day's Spotlight Score.
- **`7d` & `30d`**: Exponentially time-decayed sum with a **3-day half-life** ($2^{-\Delta t / 3}$), normalized into global share `%`, alongside period-over-period trend deltas (`trend_pct`).
- **Geopolitical Relations**: Bilateral co-occurrence counts and Jaccard similarity between countries appearing substantively in the same articles.

---

## Web UI & Static Hosting

The frontend in `www/` provides five interactive views with dark/light theme support, `24h` / `7d` / `30d` window toggles, continent filtering, a **Regional Media Lens**, and a **Time Machine** date slider:

- **Daily Briefing Strip**: Instant 3-card briefing highlighting today's **#1 Spotlight**, **Biggest Surge / Breaking Momentum**, and **Regional Blindspot** (stories heavily covered by regional media but largely missed by EU/NA outlets).
- **Media Perspective Lens (`?lens=EU|NA|AS|ME|AF|SA`)**: Compare the global spotlight through European, North American, Asia-Pacific, Middle Eastern, African, or Latin American newsrooms — with rank-shift badges vs global media and live World Map re-coloring.
- **Topic Pills & Story Clustering**: Pure-Python TF-IDF keywords appear under every country row explaining *why* it's trending, while duplicate multi-publisher coverage collapses into expandable story clusters.
- **Time Machine Slider (`?date=YYYY-MM-DD`)**: Scrub backward/forward across any archived day, click **Play** to animate the World Map or Spotlight Spectrum day by day, and click any archived headline to open its original URL.
1. **Spotlight**: Modernized *Rainbow Spectrum* proportional bars (rainbow or continent-colored) paired with a searchable, clustered Live Headlines panel, country inspector card, and cross-border-only filter.
2. **World Map**: Interactive D3 v7 Natural Earth choropleth (`world-atlas@2` joined by exact ISO numeric code) with zoom/pan, Media Lens switching, topic tooltips, and click-to-inspect.
3. **Timeline**: Toggle between a 30-day **Streamgraph** and a **Country × Day Heatmap Matrix** (click any cell to jump the Time Machine to that country and day).
4. **Relations**: Interactive D3 v7 **Co-occurrence Chord** diagram and top bilateral country pairs.
5. **Sources & Math**: Live feed roster health table and scoring methodology breakdown.

### Deploying / External Data Hosting

Because the UI is completely static, you can deploy `www/` directly to GitHub Pages, Netlify, Cloudflare Pages, or S3.

- By default, the UI reads `./data/*.json`.
- To serve `www/data/` from an external bucket or CDN, pass `?data=https://your-bucket.example.com` in the URL or define `window.NEWSROOM_DATA_URL` before loading `js/app.js`.

### Scheduling Updates (Cron Example)

Refresh every 4 hours on a server:

```cron
0 */4 * * * cd /path/to/newsfromtheworld && .venv/bin/thenewsroom run >> newsroom.log 2>&1
```

---

## Exported JSON Datasets (`www/data/`)

| File | Contents |
| --- | --- |
| `summary.json` | Last update timestamp, aggregate stats, scoring model parameters, and `1d` / `7d` / `30d` country rankings |
| `headlines.json` | Latest 500 substantive headlines with source, region, summary snippet, and matched country tags |
| `timeline.json` | Daily scores, article counts, and publisher counts for top countries and continents over the last 30 days |
| `network.json` | Top co-occurring country nodes and bilateral shared-story edges with Jaccard strength |
| `sources.json` | Per-feed health status, HTTP codes, article totals, full-text extraction counts, and countries covered |
| `archive/YYYY-MM-DD.json` | Per-day Time Machine snapshot (`1d`/`7d`/`30d` rankings as of that date, clickable headlines with URLs, and co-occurrence network) |

---

## Development & Testing

```bash
# Run the test suite
make test

# Run Ruff linter
make lint

# Re-analyze all stored articles after editing countries.json or scoring rules
.venv/bin/thenewsroom analyze --reanalyze && .venv/bin/thenewsroom export
```

---

## Project Layout

```text
.
├── feeds.json                 # 60 verified worldwide RSS sources
├── Makefile                   # Common dev, pipeline, lint, and test targets
├── pyproject.toml             # Python 3.11+ package, Ruff, and Pytest config
├── requirements.txt           # Runtime dependencies
├── thenewsroom.py             # CLI entrypoint wrapper
├── newsroom/
│   ├── cli.py                 # CLI subcommands (run, fetch, extract, analyze, export, stats, serve)
│   ├── db.py                  # SQLite WAL schema and persistence layer
│   ├── matcher.py             # Longest-match-first country & stop-phrase recognizer
│   ├── pipeline.py            # Async RSS fetcher, trafilatura extractor, and JSON exporter
│   ├── scoring.py             # 2026 Spotlight Score, recency decay, and co-occurrence math
│   └── data/countries.json    # 250 countries (ISO2/ISO3/numeric, aliases, demonyms, stop-phrases)
├── tests/                     # Pytest suite (matcher, scoring math, DB/export contract)
├── www/                       # Zero-build 2026 web UI (HTML, CSS, ES modules, D3 v7)
│   └── data/                  # Exported static JSON datasets
└── legacy/                    # Archived 2013–2020 Python 2/Postgres/Node/D3 v2 artifacts
```

---

## License

MIT

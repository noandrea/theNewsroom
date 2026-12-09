"""Async ETL & static JSON export pipeline for The Newsroom."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from calendar import timegm
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import feedparser
import httpx
import trafilatura
from bs4 import BeautifulSoup

from newsroom.db import DEFAULT_DB_PATH, NewsroomDB
from newsroom.matcher import CountryMatcher
from newsroom.og_card import generate_og_card
from newsroom.scoring import (
    HALF_LIFE_DAYS,
    HOME_ORIGIN_DAMPENING,
    PERSPECTIVE_LENSES,
    REGION_BREADTH_BONUS,
    TITLE_BOOST,
    RankedCountry,
    compute_blindspot_candidates,
    compute_cooccurrence_edges,
    compute_daily_metrics,
    compute_perspective_rankings,
    compute_window_rankings,
)
from newsroom.topics import cluster_headlines, extract_country_topics

log = logging.getLogger("newsroom")

USER_AGENT = "TheNewsroom/2.0 (+https://github.com/noandrea/theNewsroom)"

TRACKING_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "utm_id",
    "fbclid",
    "gclid",
    "mc_cid",
    "mc_eid",
    "ref",
    "src",
    "ocid",
    "ncid",
}


def canonicalize_url(raw_url: str) -> str:
    """Strip common tracking query parameters and fragments for clean deduplication."""
    parsed = urlparse(raw_url.strip())
    query_pairs = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=False)
        if k.lower() not in TRACKING_PARAMS and not k.lower().startswith("utm_")
    ]
    cleaned = parsed._replace(query=urlencode(query_pairs), fragment="")
    return urlunparse(cleaned)


def hash_url(url: str) -> str:
    return hashlib.sha1(canonicalize_url(url).encode("utf-8")).hexdigest()


def clean_html_text(raw: str | None) -> str:
    if not raw:
        return ""
    if "<" not in raw and "&" not in raw:
        return " ".join(raw.split())
    soup = BeautifulSoup(raw, "html.parser")
    return " ".join(soup.get_text(" ", strip=True).split())


def parse_entry_datetime(entry: dict, fallback: datetime) -> datetime:
    for field in ("published_parsed", "updated_parsed", "created_parsed"):
        parsed = entry.get(field)
        if parsed:
            try:
                dt = datetime.fromtimestamp(timegm(parsed), tz=UTC)
                # Guard against bogus far-future timestamps from broken feeds
                if dt > fallback + timedelta(hours=12):
                    return fallback
                return dt
            except (OverflowError, ValueError, TypeError):
                continue
    return fallback


async def _fetch_single_feed(
    client: httpx.AsyncClient,
    sem: asyncio.Semaphore,
    feed_row: dict,
    *,
    force: bool = False,
) -> tuple[int, int | None, bytes | None, str | None, str | None, str | None]:
    headers: dict[str, str] = {}
    if not force:
        if feed_row["etag"]:
            headers["If-None-Match"] = feed_row["etag"]
        if feed_row["modified"]:
            headers["If-Modified-Since"] = feed_row["modified"]

    async with sem:
        try:
            resp = await client.get(feed_row["url"], headers=headers, follow_redirects=True, timeout=15.0)
            if resp.status_code == 304:
                return (feed_row["feed_id"], 304, None, feed_row["etag"], feed_row["modified"], None)
            if resp.status_code >= 400:
                return (
                    feed_row["feed_id"],
                    resp.status_code,
                    None,
                    None,
                    None,
                    f"HTTP {resp.status_code}",
                )
            return (
                feed_row["feed_id"],
                resp.status_code,
                resp.content,
                resp.headers.get("etag"),
                resp.headers.get("last-modified"),
                None,
            )
        except Exception as exc:
            return (feed_row["feed_id"], None, None, None, None, str(exc)[:180])


async def fetch_feeds_async(
    db: NewsroomDB,
    *,
    max_entries_per_feed: int = 30,
    max_age_days: int = 14,
    concurrency: int = 12,
    force: bool = False,
) -> dict[str, int]:
    feeds = [dict(r) for r in db.get_active_feeds()]
    if not feeds:
        log.warning("No active feeds found. Run `import` first.")
        return {"feeds": 0, "new_articles": 0, "errors": 0}

    now = datetime.now(UTC)
    cutoff = now - timedelta(days=max_age_days)
    sem = asyncio.Semaphore(concurrency)

    async with httpx.AsyncClient(headers={"User-Agent": USER_AGENT}) as client:
        results = await asyncio.gather(*(_fetch_single_feed(client, sem, f, force=force) for f in feeds))

    feed_by_id = {f["feed_id"]: f for f in feeds}
    new_articles = 0
    errors = 0

    for feed_id, status, content, etag, modified, err in results:
        feed_meta = feed_by_id[feed_id]
        if err:
            errors += 1
            log.warning("Feed failed [%s]: %s", feed_meta["name"], err)
            db.update_feed_state(feed_id, status=status, error=err)
            continue

        if status == 304 or content is None:
            log.info("Feed unchanged (304) [%s]", feed_meta["name"])
            db.update_feed_state(feed_id, status=304, last_update=now.isoformat(), error=None)
            continue

        parsed = feedparser.parse(content)
        feed_new = 0
        for entry in parsed.entries[:max_entries_per_feed]:
            link = entry.get("link")
            title = clean_html_text(entry.get("title"))
            if not link or not title:
                continue

            pub_dt = parse_entry_datetime(entry, now)
            if pub_dt < cutoff:
                continue

            desc_raw = entry.get("summary") or entry.get("description") or ""
            desc = clean_html_text(desc_raw)
            author = entry.get("author")
            clean_url = canonicalize_url(link)
            a_hash = hash_url(clean_url)

            if db.insert_article(
                article_hash=a_hash,
                feed_id=feed_id,
                url=clean_url,
                title=title,
                published=pub_dt,
                author=author,
                description=desc,
            ):
                feed_new += 1

        new_articles += feed_new
        db.update_feed_state(
            feed_id,
            etag=etag,
            modified=modified,
            last_update=now.isoformat(),
            status=status,
            error=None,
        )
        log.info("Feed [%s]: +%d new articles (%d parsed)", feed_meta["name"], feed_new, len(parsed.entries))

    db.conn.commit()
    return {"feeds": len(feeds), "new_articles": new_articles, "errors": errors}


async def _extract_single_article(
    client: httpx.AsyncClient,
    sem: asyncio.Semaphore,
    row: dict,
) -> tuple[str, str, str, str | None, bool]:
    """Return (hash, text, method, img_url, is_error)."""
    fallback_text = (row.get("description") or "").strip()
    async with sem:
        try:
            resp = await client.get(row["url"], follow_redirects=True, timeout=12.0)
            if resp.status_code < 400 and resp.text:
                extracted = trafilatura.extract(
                    resp.text,
                    include_comments=False,
                    include_tables=False,
                    no_fallback=False,
                )
                if extracted and len(extracted.strip()) >= 120:
                    return (row["hash"], extracted.strip(), "trafilatura", None, False)
            # Paywall / short page / blocked -> gracefully use RSS summary
            if fallback_text:
                return (row["hash"], fallback_text, "rss_summary", None, False)
            return (row["hash"], row["title"], "title_only", None, False)
        except Exception:
            if fallback_text:
                return (row["hash"], fallback_text, "rss_summary", None, False)
            return (row["hash"], "", "", None, True)


async def extract_articles_async(
    db: NewsroomDB,
    *,
    limit: int | None = None,
    concurrency: int = 12,
    skip_network: bool = False,
) -> dict[str, int]:
    rows = [dict(r) for r in db.get_articles_to_extract(limit=limit)]
    if not rows:
        return {"processed": 0, "full_text": 0, "rss_fallback": 0, "errors": 0}

    full_text = 0
    rss_fallback = 0
    errors = 0

    if skip_network:
        for row in rows:
            text = (row.get("description") or row["title"] or "").strip()
            method = "rss_summary" if row.get("description") else "title_only"
            db.mark_article_extracted(row["hash"], content=text, method=method)
            rss_fallback += 1
        db.conn.commit()
        return {
            "processed": len(rows),
            "full_text": 0,
            "rss_fallback": rss_fallback,
            "errors": 0,
        }

    sem = asyncio.Semaphore(concurrency)
    async with httpx.AsyncClient(headers={"User-Agent": USER_AGENT}) as client:
        # Process in chunks to commit incrementally and avoid unbounded tasks
        chunk_size = 60
        for idx in range(0, len(rows), chunk_size):
            batch = rows[idx : idx + chunk_size]
            results = await asyncio.gather(*(_extract_single_article(client, sem, r) for r in batch))
            for a_hash, text, method, img_url, is_err in results:
                if is_err:
                    db.mark_article_extract_error(a_hash)
                    errors += 1
                else:
                    db.mark_article_extracted(a_hash, content=text, method=method, img_url=img_url)
                    if method == "trafilatura":
                        full_text += 1
                    else:
                        rss_fallback += 1
            db.conn.commit()
            log.info(
                "Extracted %d/%d articles (full=%d, rss_fallback=%d, err=%d)",
                min(idx + chunk_size, len(rows)),
                len(rows),
                full_text,
                rss_fallback,
                errors,
            )

    return {
        "processed": len(rows),
        "full_text": full_text,
        "rss_fallback": rss_fallback,
        "errors": errors,
    }


def analyze_articles(
    db: NewsroomDB,
    matcher: CountryMatcher | None = None,
    *,
    reanalyze: bool = False,
) -> dict[str, int]:
    matcher = matcher or CountryMatcher()
    rows = db.get_articles_to_analyze(reanalyze=reanalyze)
    matched_articles = 0
    total_links = 0

    for row in rows:
        body = row["content"] or row["description"] or ""
        matches = matcher.extract(row["title"], body)
        db.save_article_matches(row["hash"], row["feed_id"], row["article_day"], matches)
        if any(m.is_substantive for m in matches):
            matched_articles += 1
        total_links += len(matches)

    db.conn.commit()
    log.info(
        "Analyzed %d articles (%d matched at least one country, %d country links)",
        len(rows),
        matched_articles,
        total_links,
    )
    return {
        "analyzed": len(rows),
        "matched_articles": matched_articles,
        "country_links": total_links,
    }


def export_static_data(
    db: NewsroomDB,
    output_dir: Path | str = Path("www/data"),
    matcher: CountryMatcher | None = None,
    *,
    rebuild_archive: bool = False,
    archive_refresh_days: int = 14,
) -> dict[str, object]:
    matcher = matcher or CountryMatcher()
    out = Path(output_dir)
    archive_dir = out / "archive"
    archive_dir.mkdir(parents=True, exist_ok=True)

    now_iso = datetime.now(UTC).isoformat()
    active_days = db.fetch_active_days()
    ref_day = active_days[-1] if active_days else datetime.now(UTC).date()

    # Determine which daily archive files need (re)generation
    refresh_cutoff = ref_day - timedelta(days=archive_refresh_days - 1)
    days_to_export = [
        d
        for d in active_days
        if rebuild_archive or d >= refresh_cutoff or not (archive_dir / f"{d.isoformat()}.json").exists()
    ]

    # Load enough history for accurate 30d + prior-period trend calculations across all exported days
    if active_days and (rebuild_archive or any(d < refresh_cutoff for d in days_to_export)):
        signals = db.fetch_signals(since_day=None)
    else:
        since_day = (min(days_to_export) if days_to_export else ref_day) - timedelta(days=60)
        signals = db.fetch_signals(since_day=since_day)

    daily_metrics = compute_daily_metrics(signals)
    country_kw_map = {iso3: info.keywords for iso3, info in matcher.countries.items()}

    def format_ranked(
        ranked: list[RankedCountry],
        topics_map: dict[str, list[str]],
        global_rank_map: dict[str, int] | None = None,
    ) -> list[dict]:
        items = []
        for rank_idx, r in enumerate(ranked, start=1):
            c_info = matcher.countries.get(r.iso3)
            entry = {
                "rank": rank_idx,
                "iso3": r.iso3,
                "iso2": c_info.iso2 if c_info else "",
                "iso_numeric": c_info.iso_numeric if c_info else "",
                "name": c_info.name if c_info else r.iso3,
                "continent": c_info.continent if c_info else "Unknown",
                "continent_code": c_info.continent_code if c_info else "UN",
                "score": r.score,
                "share_pct": r.share_pct,
                "articles": r.articles_count,
                "publishers": r.publishers_count,
                "regions": r.regions_count,
                "headlines": r.headline_count,
                "international_ratio": r.international_ratio,
                "trend_pct": r.trend_pct,
                "topics": topics_map.get(r.iso3, [])[:3],
            }
            if global_rank_map is not None:
                g_rank = global_rank_map.get(r.iso3)
                entry["global_rank"] = g_rank
                entry["rank_delta"] = (g_rank - rank_idx) if g_rank is not None else None
            items.append(entry)
        return items

    def serialize_rankings(
        target_day: date,
        window_days: int,
        use_decay: bool,
        topics_map: dict[str, list[str]],
    ) -> tuple[list[RankedCountry], list[dict]]:
        ranked = compute_window_rankings(
            signals,
            daily_metrics,
            reference_day=target_day,
            window_days=window_days,
            use_decay=use_decay,
        )
        return ranked, format_ranked(ranked, topics_map)

    def build_perspectives(
        target_day: date,
        topics_map: dict[str, list[str]],
        r1_global: list[dict],
        r7_global: list[dict],
    ) -> dict[str, dict]:
        g_rank_1d = {r["iso3"]: r["rank"] for r in r1_global}
        g_rank_7d = {r["iso3"]: r["rank"] for r in r7_global}
        persp_1d = compute_perspective_rankings(signals, target_day, window_days=1, use_decay=False)
        persp_7d = compute_perspective_rankings(signals, target_day, window_days=7, use_decay=True)
        result: dict[str, dict] = {}
        for lens_key, (label, regions) in PERSPECTIVE_LENSES.items():
            result[lens_key] = {
                "label": label,
                "regions": sorted(regions),
                "1d": format_ranked(persp_1d.get(lens_key, [])[:25], topics_map, g_rank_1d),
                "7d": format_ranked(persp_7d.get(lens_key, [])[:25], topics_map, g_rank_7d),
            }
        return result

    def build_briefing(
        target_day: date,
        r1_items: list[dict],
        r7_raw: list[RankedCountry],
        r7_items: list[dict],
        topics_map: dict[str, list[str]],
    ) -> dict:
        top_spotlight = None
        if r7_items:
            t = r7_items[0]
            top_spotlight = {
                "iso3": t["iso3"],
                "name": t["name"],
                "continent": t["continent"],
                "score": t["score"],
                "share_pct": t["share_pct"],
                "articles": t["articles"],
                "publishers": t["publishers"],
                "regions": t["regions"],
                "topics": t.get("topics", []),
            }

        # Biggest Surge: prioritize positive period-over-period trend_pct; fallback to 24h velocity
        top_iso = top_spotlight["iso3"] if top_spotlight else None
        trend_pool = [
            r
            for r in r7_items
            if r["articles"] >= 3
            and r["publishers"] >= 2
            and isinstance(r.get("trend_pct"), float)
            and r["trend_pct"] > 0
        ]
        biggest_surge = None
        if trend_pool:
            non_top = [r for r in trend_pool if r["iso3"] != top_iso]
            chosen = max(non_top or trend_pool, key=lambda r: (r["trend_pct"], r["publishers"]))
            biggest_surge = {
                "mode": "trend",
                "iso3": chosen["iso3"],
                "name": chosen["name"],
                "continent": chosen["continent"],
                "metric_label": f"+{round(chosen['trend_pct'])}% vs prior week",
                "score": chosen["score"],
                "articles": chosen["articles"],
                "publishers": chosen["publishers"],
                "topics": chosen.get("topics", []),
            }
        elif r1_items:
            r7_by_iso = {r["iso3"]: r for r in r7_items}
            vel_pool = []
            for r1 in r1_items:
                if r1["articles"] < 2 or r1["publishers"] < 2:
                    continue
                r7_score = r7_by_iso.get(r1["iso3"], {}).get("score", r1["score"])
                vel = round((r1["score"] / max(r7_score, 0.01)) * 100.0, 1)
                vel_pool.append((vel, r1))
            non_top_v = [item for item in vel_pool if item[1]["iso3"] != top_iso]
            candidates_v = non_top_v or vel_pool
            if candidates_v:
                best_vel, chosen = max(candidates_v, key=lambda x: (x[0], x[1]["publishers"], x[1]["score"]))
                biggest_surge = {
                    "mode": "momentum",
                    "iso3": chosen["iso3"],
                    "name": chosen["name"],
                    "continent": chosen["continent"],
                    "metric_label": f"{chosen['articles']} stories today · {chosen['publishers']} publishers",
                    "score": chosen["score"],
                    "articles": chosen["articles"],
                    "publishers": chosen["publishers"],
                    "topics": chosen.get("topics", []),
                }

        # Regional Blindspot: strong regional coverage with <= 1 Western (EU/NA) publisher
        blindspots = compute_blindspot_candidates(signals, r7_raw, reference_day=target_day, window_days=7)
        blindspot = None
        if blindspots:
            b = blindspots[0]
            c_info = matcher.countries.get(b["iso3"])
            blindspot = {
                **b,
                "name": c_info.name if c_info else b["iso3"],
                "continent": c_info.continent if c_info else "Unknown",
                "topics": topics_map.get(b["iso3"], [])[:3],
            }

        return {
            "top_spotlight": top_spotlight,
            "biggest_surge": biggest_surge,
            "blindspot": blindspot,
        }

    def build_network(target_day: date, r7d: list[dict], r30d: list[dict]) -> dict:
        top_net_isos = {r["iso3"] for r in r7d[:30]}
        net_window = 7
        edges = compute_cooccurrence_edges(
            signals, reference_day=target_day, window_days=7, top_countries=top_net_isos, min_shared=2
        )
        if len(edges) < 5:
            net_window = 30
            top_net_isos = {r["iso3"] for r in r30d[:30]}
            edges = compute_cooccurrence_edges(
                signals, reference_day=target_day, window_days=30, top_countries=top_net_isos, min_shared=1
            )
        connected_isos = {e["source"] for e in edges} | {e["target"] for e in edges}
        rank_lookup = {r["iso3"]: r for r in r7d}
        nodes = []
        for iso3 in sorted(connected_isos, key=lambda i: rank_lookup.get(i, {}).get("score", 0), reverse=True):
            c_info = matcher.countries.get(iso3)
            r_meta = rank_lookup.get(iso3, {})
            nodes.append(
                {
                    "iso3": iso3,
                    "name": c_info.name if c_info else iso3,
                    "continent": c_info.continent if c_info else "Unknown",
                    "continent_code": c_info.continent_code if c_info else "UN",
                    "score": r_meta.get("score", 0),
                    "articles": r_meta.get("articles", 0),
                }
            )
        return {
            "updated_at": now_iso,
            "window_days": net_window,
            "nodes": nodes,
            "edges": edges[:80],
        }

    # Fetch live headlines first (guaranteeing every country in the 30d window has clickable stories)
    raw_headlines = db.fetch_recent_headlines(
        limit=600,
        ensure_since_day=ref_day - timedelta(days=29),
        min_per_country=3,
    )
    headlines = cluster_headlines(raw_headlines)
    live_topics = extract_country_topics(headlines, country_kw_map, top_k=4)

    _, rankings_1d = serialize_rankings(ref_day, 1, False, live_topics)
    r7_raw_live, rankings_7d = serialize_rankings(ref_day, 7, True, live_topics)
    _, rankings_30d = serialize_rankings(ref_day, 30, True, live_topics)
    live_perspectives = build_perspectives(ref_day, live_topics, rankings_1d, rankings_7d)
    live_briefing = build_briefing(ref_day, rankings_1d, r7_raw_live, rankings_7d, live_topics)

    # Export per-day Time Machine snapshots (archive/YYYY-MM-DD.json)
    signals_by_day: dict[date, list] = defaultdict(list)
    for sig in signals:
        signals_by_day[sig.article_day].append(sig)

    for day in days_to_export:
        day_headlines = cluster_headlines(db.fetch_headlines_for_day(day, limit=500))
        day_topics = live_topics if day == ref_day else extract_country_topics(day_headlines, country_kw_map, top_k=4)
        if day == ref_day:
            day_r1, day_r7_raw, day_r7, day_r30 = rankings_1d, r7_raw_live, rankings_7d, rankings_30d
            day_perspectives = live_perspectives
            day_briefing = live_briefing
        else:
            _, day_r1 = serialize_rankings(day, 1, False, day_topics)
            day_r7_raw, day_r7 = serialize_rankings(day, 7, True, day_topics)
            _, day_r30 = serialize_rankings(day, 30, True, day_topics)
            day_perspectives = build_perspectives(day, day_topics, day_r1, day_r7)
            day_briefing = build_briefing(day, day_r1, day_r7_raw, day_r7, day_topics)

        day_sigs = signals_by_day.get(day, [])
        day_stats = {
            "articles": len({s.article_hash for s in day_sigs}),
            "publishers": len({s.publisher for s in day_sigs if s.publisher}),
            "countries": len({s.country_iso3 for s in day_sigs}),
        }
        snapshot = {
            "day": day.isoformat(),
            "updated_at": now_iso,
            "stats": day_stats,
            "briefing": day_briefing,
            "perspectives": day_perspectives,
            "rankings": {
                "1d": day_r1,
                "7d": day_r7,
                "30d": day_r30,
            },
            "headlines": day_headlines,
            "network": build_network(day, day_r7, day_r30),
        }
        (archive_dir / f"{day.isoformat()}.json").write_text(
            json.dumps(snapshot, separators=(",", ":"), ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

    # Build lightweight date index for the UI Time Machine slider
    top_by_day: dict[date, tuple[str, str, float]] = {}
    for m in daily_metrics:
        prev = top_by_day.get(m.day)
        if prev is None or m.score > prev[2]:
            c_info = matcher.countries.get(m.iso3)
            top_by_day[m.day] = (m.iso3, c_info.name if c_info else m.iso3, m.score)

    available_days = []
    for d in active_days:
        day_sigs = signals_by_day.get(d, [])
        top_info = top_by_day.get(d)
        available_days.append(
            {
                "day": d.isoformat(),
                "articles": len({s.article_hash for s in day_sigs}) if day_sigs else None,
                "top_iso3": top_info[0] if top_info else None,
                "top_country": top_info[1] if top_info else None,
            }
        )

    counts = db.summary_counts()
    summary = {
        "updated_at": now_iso,
        "reference_day": ref_day.isoformat(),
        "available_days": available_days,
        "stats": counts,
        "briefing": live_briefing,
        "perspectives": live_perspectives,
        "scoring_model": {
            "version": "2026.1",
            "formula": "ln(1 + A) * (1 + ln(1 + S)) * (1 + 0.25 * max(0, R - 1))",
            "title_weight": 3.0,
            "title_boost": TITLE_BOOST,
            "home_origin_dampening": HOME_ORIGIN_DAMPENING,
            "region_breadth_bonus": REGION_BREADTH_BONUS,
            "recency_half_life_days": HALF_LIFE_DAYS,
        },
        "rankings": {
            "1d": rankings_1d,
            "7d": rankings_7d,
            "30d": rankings_30d,
        },
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Headlines feed (latest 500 clustered substantive stories)
    (out / "headlines.json").write_text(
        json.dumps({"updated_at": now_iso, "items": headlines}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    # Timeline (last 30 days, top 35 countries by 30d score + continent totals)
    window_start = ref_day - timedelta(days=29)
    days_list = sorted({m.day for m in daily_metrics if window_start <= m.day <= ref_day})
    if not days_list:
        days_list = [ref_day]
    day_strs = [d.isoformat() for d in days_list]

    top_35 = [r["iso3"] for r in rankings_30d[:35]]
    metric_lookup = {(m.day.isoformat(), m.iso3): m for m in daily_metrics}

    series = []
    for iso3 in top_35:
        c_info = matcher.countries.get(iso3)
        points = []
        for ds in day_strs:
            m = metric_lookup.get((ds, iso3))
            points.append(
                {
                    "day": ds,
                    "score": round(m.score, 2) if m else 0.0,
                    "articles": m.articles_count if m else 0,
                    "publishers": m.publishers_count if m else 0,
                }
            )
        series.append(
            {
                "iso3": iso3,
                "name": c_info.name if c_info else iso3,
                "continent": c_info.continent if c_info else "Unknown",
                "continent_code": c_info.continent_code if c_info else "UN",
                "points": points,
            }
        )

    continent_daily: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for m in daily_metrics:
        ds = m.day.isoformat()
        if ds in day_strs:
            c_info = matcher.countries.get(m.iso3)
            cont = c_info.continent if c_info else "Other"
            continent_daily[cont][ds] += m.score

    continents_series = [
        {
            "continent": cont,
            "points": [{"day": ds, "score": round(day_map.get(ds, 0.0), 2)} for ds in day_strs],
        }
        for cont, day_map in sorted(continent_daily.items())
    ]

    timeline = {
        "updated_at": now_iso,
        "days": day_strs,
        "countries": series,
        "continents": continents_series,
    }
    (out / "timeline.json").write_text(json.dumps(timeline, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Bilateral country co-occurrence network
    network = build_network(ref_day, rankings_7d, rankings_30d)
    (out / "network.json").write_text(json.dumps(network, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Sources report
    sources = db.fetch_source_stats()
    (out / "sources.json").write_text(
        json.dumps({"updated_at": now_iso, "sources": sources}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    # Social OpenGraph preview card (1200x630 PNG)
    generate_og_card(summary, out / "og-card.png")

    # Lightweight version pointer written last so clients never see a new timestamp before files are ready
    (out / "version.json").write_text(
        json.dumps(
            {"updated_at": now_iso, "reference_day": ref_day.isoformat()},
            separators=(",", ":"),
        )
        + "\n",
        encoding="utf-8",
    )

    log.info(
        "Exported static JSON to %s (%d countries in 7d, %d headlines, %d network edges, %d archive snapshots)",
        out,
        len(rankings_7d),
        len(headlines),
        len(network["edges"]),
        len(days_to_export),
    )
    return {
        "output_dir": str(out),
        "countries_7d": len(rankings_7d),
        "headlines": len(headlines),
        "edges": len(network["edges"]),
        "archive_days_written": len(days_to_export),
        "available_days": len(active_days),
    }


def run_full_pipeline(
    *,
    db_path: Path | str = DEFAULT_DB_PATH,
    feeds_path: Path | str = Path("feeds.json"),
    output_dir: Path | str = Path("www/data"),
    max_entries_per_feed: int = 30,
    max_age_days: int = 14,
    extract_limit: int | None = None,
    skip_extract_network: bool = False,
    reanalyze: bool = False,
    force_fetch: bool = False,
) -> dict[str, object]:
    matcher = CountryMatcher()
    with NewsroomDB(db_path) as db:
        db.seed_countries(matcher.all_countries())
        if Path(feeds_path).exists():
            db.import_feeds(feeds_path)
        fetch_res = asyncio.run(
            fetch_feeds_async(
                db,
                max_entries_per_feed=max_entries_per_feed,
                max_age_days=max_age_days,
                force=force_fetch,
            )
        )
        extract_res = asyncio.run(
            extract_articles_async(
                db,
                limit=extract_limit,
                skip_network=skip_extract_network,
            )
        )
        analyze_res = analyze_articles(db, matcher=matcher, reanalyze=reanalyze)
        export_res = export_static_data(db, output_dir=output_dir, matcher=matcher, rebuild_archive=reanalyze)
    return {
        "fetch": fetch_res,
        "extract": extract_res,
        "analyze": analyze_res,
        "export": export_res,
    }

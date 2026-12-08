"""Command-line interface for The Newsroom."""

from __future__ import annotations

import argparse
import asyncio
import http.server
import logging
import socketserver
from functools import partial
from pathlib import Path

from newsroom.db import DEFAULT_DB_PATH, NewsroomDB
from newsroom.matcher import CountryMatcher
from newsroom.pipeline import (
    analyze_articles,
    export_static_data,
    extract_articles_async,
    fetch_feeds_async,
    run_full_pipeline,
)


def _configure_logging(debug: bool) -> None:
    logging.basicConfig(
        level=logging.DEBUG if debug else logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        datefmt="%H:%M:%S",
    )
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    logging.getLogger("trafilatura").setLevel(logging.WARNING)


def cmd_import(args: argparse.Namespace) -> None:
    matcher = CountryMatcher()
    with NewsroomDB(args.db) as db:
        n_countries = db.seed_countries(matcher.all_countries())
        total, upserted = db.import_feeds(args.feeds)
    print(f"Seeded {n_countries} countries and imported {upserted}/{total} feeds into {args.db}")


def cmd_fetch(args: argparse.Namespace) -> None:
    with NewsroomDB(args.db) as db:
        res = asyncio.run(
            fetch_feeds_async(
                db,
                max_entries_per_feed=args.max_entries,
                max_age_days=args.max_age_days,
                force=args.force,
            )
        )
    print(f"Fetched {res['feeds']} feeds: +{res['new_articles']} new articles ({res['errors']} errors)")


def cmd_extract(args: argparse.Namespace) -> None:
    with NewsroomDB(args.db) as db:
        res = asyncio.run(
            extract_articles_async(
                db,
                limit=args.limit,
                skip_network=args.rss_only,
            )
        )
    print(
        f"Extracted {res['processed']} articles "
        f"(full={res['full_text']}, rss_fallback={res['rss_fallback']}, errors={res['errors']})"
    )


def cmd_analyze(args: argparse.Namespace) -> None:
    with NewsroomDB(args.db) as db:
        res = analyze_articles(db, reanalyze=args.reanalyze)
    print(
        f"Analyzed {res['analyzed']} articles "
        f"({res['matched_articles']} matched countries, {res['country_links']} total links)"
    )


def cmd_export(args: argparse.Namespace) -> None:
    with NewsroomDB(args.db) as db:
        res = export_static_data(db, output_dir=args.output, rebuild_archive=args.rebuild_archive)
    print(
        f"Exported to {res['output_dir']} "
        f"({res['countries_7d']} ranked countries, {res['headlines']} headlines, "
        f"{res['edges']} edges, {res['archive_days_written']}/{res['available_days']} archive days)"
    )


def cmd_run(args: argparse.Namespace) -> None:
    res = run_full_pipeline(
        db_path=args.db,
        feeds_path=args.feeds,
        output_dir=args.output,
        max_entries_per_feed=args.max_entries,
        max_age_days=args.max_age_days,
        extract_limit=args.extract_limit,
        skip_extract_network=args.rss_only,
        reanalyze=args.reanalyze,
        force_fetch=args.force,
    )
    print(
        f"Done! +{res['fetch']['new_articles']} new articles | "
        f"extracted {res['extract']['processed']} (full={res['extract']['full_text']}) | "
        f"analyzed {res['analyze']['analyzed']} | "
        f"exported {res['export']['countries_7d']} ranked countries -> {res['export']['output_dir']}"
    )


def cmd_stats(args: argparse.Namespace) -> None:
    matcher = CountryMatcher()
    with NewsroomDB(args.db) as db:
        counts = db.summary_counts()
        ref = db.fetch_latest_article_day()
        print(f"Database: {args.db}")
        print(f"Latest article day: {ref}")
        for k, v in counts.items():
            print(f"  {k}: {v}")
        if ref:
            from newsroom.scoring import compute_daily_metrics, compute_window_rankings

            signals = db.fetch_signals()
            daily = compute_daily_metrics(signals)
            top = compute_window_rankings(signals, daily, ref, window_days=7)[:15]
            print("\nTop 15 Countries (7-day decayed Spotlight Score):")
            for i, r in enumerate(top, 1):
                name = matcher.countries[r.iso3].name if r.iso3 in matcher.countries else r.iso3
                print(
                    f"  {i:2d}. {name:22s} ({r.iso3})  score={r.score:6.2f}  "
                    f"share={r.share_pct:5.1f}%  articles={r.articles_count:3d}  "
                    f"publishers={r.publishers_count:2d}  regions={r.regions_count}"
                )


def cmd_serve(args: argparse.Namespace) -> None:
    directory = Path(args.dir).resolve()
    handler = partial(http.server.SimpleHTTPRequestHandler, directory=str(directory))
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer((args.host, args.port), handler) as httpd:
        print(f"Serving {directory} at http://{args.host}:{args.port}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped.")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="thenewsroom",
        description="The Newsroom — worldwide news spotlight aggregator and exporter.",
    )
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH), help="SQLite database path")
    parser.add_argument("--debug", action="store_true", help="Enable verbose debug logging")

    sub = parser.add_subparsers(dest="command", required=True)

    p_import = sub.add_parser("import", help="Seed countries and import RSS feeds")
    p_import.add_argument("-f", "--feeds", default="feeds.json", help="Path to feeds.json")
    p_import.set_defaults(func=cmd_import)

    p_fetch = sub.add_parser("fetch", help="Fetch latest articles from active RSS feeds")
    p_fetch.add_argument("--max-entries", type=int, default=30, help="Max entries per feed")
    p_fetch.add_argument("--max-age-days", type=int, default=14, help="Ignore entries older than N days")
    p_fetch.add_argument("--force", action="store_true", help="Ignore cached ETag/Last-Modified")
    p_fetch.set_defaults(func=cmd_fetch)

    p_extract = sub.add_parser("extract", help="Extract full article text via trafilatura")
    p_extract.add_argument("--limit", type=int, default=None, help="Max articles to extract")
    p_extract.add_argument("--rss-only", action="store_true", help="Use RSS descriptions without fetching pages")
    p_extract.set_defaults(func=cmd_extract)

    p_analyze = sub.add_parser("analyze", help="Extract country mentions from articles")
    p_analyze.add_argument("--reanalyze", action="store_true", help="Re-run matcher on all articles")
    p_analyze.set_defaults(func=cmd_analyze)

    p_export = sub.add_parser("export", help="Export static JSON datasets to www/data")
    p_export.add_argument("-o", "--output", default="www/data", help="Output directory")
    p_export.add_argument(
        "--rebuild-archive",
        action="store_true",
        help="Regenerate all historical archive/YYYY-MM-DD.json snapshots",
    )
    p_export.set_defaults(func=cmd_export)

    p_run = sub.add_parser("run", help="Run full pipeline: import -> fetch -> extract -> analyze -> export")
    p_run.add_argument("-f", "--feeds", default="feeds.json", help="Path to feeds.json")
    p_run.add_argument("-o", "--output", default="www/data", help="Output directory")
    p_run.add_argument("--max-entries", type=int, default=30, help="Max entries per feed")
    p_run.add_argument("--max-age-days", type=int, default=14, help="Ignore entries older than N days")
    p_run.add_argument("--extract-limit", type=int, default=None, help="Limit network text extractions")
    p_run.add_argument("--rss-only", action="store_true", help="Skip downloading full article HTML")
    p_run.add_argument("--reanalyze", action="store_true", help="Re-run country matching on all articles")
    p_run.add_argument("--force", action="store_true", help="Ignore feed ETag/Last-Modified cache")
    p_run.set_defaults(func=cmd_run)

    p_stats = sub.add_parser("stats", help="Print database summary and current top countries")
    p_stats.set_defaults(func=cmd_stats)

    p_serve = sub.add_parser("serve", help="Serve the static web UI locally")
    p_serve.add_argument("--dir", default="www", help="Directory to serve")
    p_serve.add_argument("--host", default="127.0.0.1", help="Bind host")
    p_serve.add_argument("--port", type=int, default=8080, help="Bind port")
    p_serve.set_defaults(func=cmd_serve)

    return parser


def main(argv: list[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)
    _configure_logging(args.debug)
    args.func(args)


if __name__ == "__main__":
    main()

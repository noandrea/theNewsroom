"""End-to-end tests for SQLite persistence, analysis, and static JSON export."""

import json
from datetime import UTC, datetime

from newsroom.db import NewsroomDB
from newsroom.matcher import CountryMatcher
from newsroom.pipeline import analyze_articles, canonicalize_url, export_static_data


def test_canonicalize_url_strips_tracking_params():
    raw = "https://example.com/news/story?id=42&utm_source=rss&fbclid=abc#section"
    assert canonicalize_url(raw) == "https://example.com/news/story?id=42"


def test_db_analyze_and_export_contract(tmp_path):
    db_path = tmp_path / "test.db"
    feeds_file = tmp_path / "feeds.json"
    out_dir = tmp_path / "export"

    feeds_file.write_text(
        json.dumps(
            {
                "feeds": [
                    {
                        "name": "BBC World",
                        "publisher": "bbc",
                        "url": "https://feeds.bbci.co.uk/news/world/rss.xml",
                        "region": "EU",
                        "origin_country": "GBR",
                    },
                    {
                        "name": "Al Jazeera",
                        "publisher": "aljazeera",
                        "url": "https://www.aljazeera.com/xml/rss/all.xml",
                        "region": "ME",
                        "origin_country": "QAT",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )

    matcher = CountryMatcher()
    now = datetime(2026, 12, 8, 12, 0, tzinfo=UTC)

    with NewsroomDB(db_path) as db:
        db.seed_countries(matcher.all_countries())
        total, upserted = db.import_feeds(feeds_file)
        assert total == 2 and upserted == 2

        feeds = db.get_active_feeds()
        f_bbc = next(f["feed_id"] for f in feeds if f["publisher"] == "bbc")
        f_aj = next(f["feed_id"] for f in feeds if f["publisher"] == "aljazeera")

        db.insert_article(
            article_hash="h1",
            feed_id=f_bbc,
            url="https://bbc.co.uk/1",
            title="Germany and France announce joint energy grid",
            published=now,
            description="Berlin and Paris signed an agreement on European energy.",
        )
        db.insert_article(
            article_hash="h2",
            feed_id=f_aj,
            url="https://aljazeera.com/1",
            title="Germany energy shift draws praise in France",
            published=now,
            description="German and French ministers met in Berlin.",
        )
        db.conn.commit()

        analyze_res = analyze_articles(db, matcher=matcher)
        assert analyze_res["analyzed"] == 2
        assert analyze_res["matched_articles"] == 2

        export_res = export_static_data(db, output_dir=out_dir, matcher=matcher)
        assert export_res["countries_7d"] >= 2

    for fname in (
        "summary.json",
        "headlines.json",
        "timeline.json",
        "network.json",
        "sources.json",
        "version.json",
        "og-card.png",
    ):
        assert (out_dir / fname).exists()

    version_data = json.loads((out_dir / "version.json").read_text(encoding="utf-8"))
    assert version_data["reference_day"] == "2026-12-08"
    assert version_data["updated_at"]

    from PIL import Image

    with Image.open(out_dir / "og-card.png") as og_img:
        assert og_img.size == (1200, 630)

    summary = json.loads((out_dir / "summary.json").read_text(encoding="utf-8"))
    top_isos = [r["iso3"] for r in summary["rankings"]["7d"]]
    assert "DEU" in top_isos and "FRA" in top_isos
    deu = next(r for r in summary["rankings"]["7d"] if r["iso3"] == "DEU")
    assert deu["iso_numeric"] == "276"
    assert deu["publishers"] == 2
    assert deu["regions"] == 2
    assert len(summary["available_days"]) == 1
    assert summary["available_days"][0]["day"] == "2026-12-08"

    snap_file = out_dir / "archive" / "2026-12-08.json"
    assert snap_file.exists()
    snap = json.loads(snap_file.read_text(encoding="utf-8"))
    assert snap["day"] == "2026-12-08"
    assert len(snap["headlines"]) == 2
    assert {h["url"] for h in snap["headlines"]} == {"https://bbc.co.uk/1", "https://aljazeera.com/1"}
    assert len(snap["rankings"]["1d"]) >= 2


def test_multi_day_archive_snapshots_preserve_historical_state(tmp_path):
    db_path = tmp_path / "hist.db"
    feeds_file = tmp_path / "feeds.json"
    out_dir = tmp_path / "export"

    feeds_file.write_text(
        json.dumps(
            {
                "feeds": [
                    {
                        "name": "BBC World",
                        "publisher": "bbc",
                        "url": "https://feeds.bbci.co.uk/news/world/rss.xml",
                        "region": "EU",
                        "origin_country": "GBR",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )

    matcher = CountryMatcher()
    day1 = datetime(2026, 12, 1, 10, 0, tzinfo=UTC)
    day2 = datetime(2026, 12, 5, 10, 0, tzinfo=UTC)

    with NewsroomDB(db_path) as db:
        db.seed_countries(matcher.all_countries())
        db.import_feeds(feeds_file)
        feed_id = db.get_active_feeds()[0]["feed_id"]

        db.insert_article(
            article_hash="d1",
            feed_id=feed_id,
            url="https://bbc.co.uk/japan-story",
            title="Japan announces economic package in Tokyo",
            published=day1,
            description="Japanese officials unveiled reforms.",
        )
        db.insert_article(
            article_hash="d2",
            feed_id=feed_id,
            url="https://bbc.co.uk/brazil-story",
            title="Brazil hosts climate talks in Brasilia",
            published=day2,
            description="Brazilian leaders addressed delegates.",
        )
        db.conn.commit()
        analyze_articles(db, matcher=matcher)
        res = export_static_data(db, output_dir=out_dir, matcher=matcher)
        assert res["available_days"] == 2
        assert res["archive_days_written"] == 2

    snap1 = json.loads((out_dir / "archive" / "2026-12-01.json").read_text(encoding="utf-8"))
    snap2 = json.loads((out_dir / "archive" / "2026-12-05.json").read_text(encoding="utf-8"))

    assert snap1["rankings"]["1d"][0]["iso3"] == "JPN"
    assert snap1["headlines"][0]["url"] == "https://bbc.co.uk/japan-story"
    assert snap2["rankings"]["1d"][0]["iso3"] == "BRA"
    assert snap2["headlines"][0]["url"] == "https://bbc.co.uk/brazil-story"
    # On Dec 5, Dec 1's Japan story is still within the 7-day rolling window
    assert {r["iso3"] for r in snap2["rankings"]["7d"]} == {"BRA", "JPN"}

    # Even with limit=1, ensure_since_day guarantees older long-tail countries remain clickable
    with NewsroomDB(db_path) as db:
        guaranteed = db.fetch_recent_headlines(
            limit=1,
            ensure_since_day=day1.date(),
            min_per_country=1,
        )
        urls = {h["url"] for h in guaranteed}
        assert "https://bbc.co.uk/japan-story" in urls
        assert "https://bbc.co.uk/brazil-story" in urls

        # Removing a feed from feeds.json deactivates it without deleting historical articles
        feeds_file.write_text(
            json.dumps(
                {
                    "feeds": [
                        {
                            "name": "Al Jazeera",
                            "publisher": "aljazeera",
                            "url": "https://www.aljazeera.com/xml/rss/all.xml",
                            "region": "ME",
                            "origin_country": "QAT",
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )
        db.import_feeds(feeds_file)
        active = db.get_active_feeds()
        assert len(active) == 1
        assert active[0]["publisher"] == "aljazeera"
        # Historical BBC articles remain intact for the Time Machine
        assert db.summary_counts()["total_articles"] == 2

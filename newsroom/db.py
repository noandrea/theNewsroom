"""SQLite persistence layer for The Newsroom."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterable
from datetime import UTC, date, datetime
from pathlib import Path

from newsroom.matcher import CountryInfo, CountryMatch
from newsroom.scoring import ArticleCountrySignal

DEFAULT_DB_PATH = Path("newsroom.db")

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS feeds (
    feed_id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT NOT NULL,
    publisher       TEXT NOT NULL,
    url             TEXT NOT NULL UNIQUE,
    region          TEXT NOT NULL DEFAULT 'INTL',
    origin_country  TEXT NOT NULL DEFAULT 'INTL',
    lang            TEXT NOT NULL DEFAULT 'en',
    topic           TEXT NOT NULL DEFAULT 'world',
    active          INTEGER NOT NULL DEFAULT 1,
    etag            TEXT,
    modified        TEXT,
    last_update     TEXT,
    last_status     INTEGER,
    last_error      TEXT
);

CREATE TABLE IF NOT EXISTS countries (
    iso3            TEXT PRIMARY KEY,
    iso2            TEXT,
    name            TEXT NOT NULL,
    continent_code  TEXT NOT NULL,
    continent       TEXT NOT NULL,
    capital         TEXT
);

CREATE TABLE IF NOT EXISTS articles (
    hash              TEXT PRIMARY KEY,
    feed_id           INTEGER NOT NULL REFERENCES feeds(feed_id) ON DELETE CASCADE,
    url               TEXT NOT NULL,
    title             TEXT NOT NULL,
    published         TEXT NOT NULL,
    article_day       TEXT NOT NULL,
    author            TEXT,
    description       TEXT,
    content           TEXT,
    img_url           TEXT,
    extraction_method TEXT,
    flag_extracted    INTEGER NOT NULL DEFAULT 0,
    flag_analyzed     INTEGER NOT NULL DEFAULT 0,
    errors            INTEGER NOT NULL DEFAULT 0,
    created_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS article_country (
    article_hash      TEXT NOT NULL REFERENCES articles(hash) ON DELETE CASCADE,
    country_iso3      TEXT NOT NULL REFERENCES countries(iso3),
    article_day       TEXT NOT NULL,
    feed_id           INTEGER NOT NULL REFERENCES feeds(feed_id) ON DELETE CASCADE,
    title_mentions    INTEGER NOT NULL DEFAULT 0,
    body_mentions     INTEGER NOT NULL DEFAULT 0,
    total_mentions    INTEGER NOT NULL DEFAULT 0,
    weighted_mentions REAL NOT NULL DEFAULT 0,
    frequency         REAL NOT NULL DEFAULT 0,
    in_title          INTEGER NOT NULL DEFAULT 0,
    is_substantive    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (article_hash, country_iso3)
);

CREATE INDEX IF NOT EXISTS idx_articles_day ON articles(article_day);
CREATE INDEX IF NOT EXISTS idx_articles_extracted ON articles(flag_extracted, errors);
CREATE INDEX IF NOT EXISTS idx_articles_analyzed ON articles(flag_extracted, flag_analyzed);
CREATE INDEX IF NOT EXISTS idx_ac_day_iso ON article_country(article_day, country_iso3);
CREATE INDEX IF NOT EXISTS idx_ac_iso ON article_country(country_iso3);
CREATE INDEX IF NOT EXISTS idx_ac_substantive ON article_country(is_substantive, article_day);
"""


class NewsroomDB:
    """Thin SQLite wrapper with WAL mode and typed helpers."""

    def __init__(self, db_path: Path | str = DEFAULT_DB_PATH) -> None:
        self.db_path = Path(db_path)
        self.conn = sqlite3.connect(self.db_path)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode = WAL;")
        self.conn.execute("PRAGMA foreign_keys = ON;")
        self.conn.executescript(SCHEMA_SQL)
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    def __enter__(self) -> NewsroomDB:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def seed_countries(self, countries: Iterable[CountryInfo]) -> int:
        rows = [(c.iso3, c.iso2, c.name, c.continent_code, c.continent, c.capital) for c in countries]
        self.conn.executemany(
            """
            INSERT INTO countries (iso3, iso2, name, continent_code, continent, capital)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(iso3) DO UPDATE SET
                iso2 = excluded.iso2,
                name = excluded.name,
                continent_code = excluded.continent_code,
                continent = excluded.continent,
                capital = excluded.capital
            """,
            rows,
        )
        self.conn.commit()
        return len(rows)

    def import_feeds(self, feeds_path: Path | str) -> tuple[int, int]:
        raw = json.loads(Path(feeds_path).read_text(encoding="utf-8"))
        feeds = raw.get("feeds", [])
        inserted = 0
        imported_urls: list[str] = []
        for f in feeds:
            active = 1 if f.get("active", True) else 0
            imported_urls.append(f["url"])
            cur = self.conn.execute(
                """
                INSERT INTO feeds (name, publisher, url, region, origin_country, lang, topic, active)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(url) DO UPDATE SET
                    name = excluded.name,
                    publisher = excluded.publisher,
                    region = excluded.region,
                    origin_country = excluded.origin_country,
                    lang = excluded.lang,
                    topic = excluded.topic,
                    active = excluded.active
                """,
                (
                    f["name"],
                    f.get("publisher") or f["name"].lower().replace(" ", "-"),
                    f["url"],
                    f.get("region", "INTL"),
                    f.get("origin_country", "INTL"),
                    f.get("lang", "en"),
                    f.get("topic", "world"),
                    active,
                ),
            )
            if cur.rowcount > 0:
                inserted += 1

        # Deactivate any previously imported feeds removed from feeds.json (preserving historical articles)
        if imported_urls:
            placeholders = ",".join("?" for _ in imported_urls)
            self.conn.execute(
                f"UPDATE feeds SET active = 0 WHERE url NOT IN ({placeholders})",
                imported_urls,
            )

        self.conn.commit()
        return len(feeds), inserted

    def get_active_feeds(self) -> list[sqlite3.Row]:
        return self.conn.execute("SELECT * FROM feeds WHERE active = 1 ORDER BY region, name").fetchall()

    def update_feed_state(
        self,
        feed_id: int,
        *,
        etag: str | None = None,
        modified: str | None = None,
        last_update: str | None = None,
        status: int | None = None,
        error: str | None = None,
    ) -> None:
        self.conn.execute(
            """
            UPDATE feeds
            SET etag = COALESCE(?, etag),
                modified = COALESCE(?, modified),
                last_update = COALESCE(?, last_update),
                last_status = ?,
                last_error = ?
            WHERE feed_id = ?
            """,
            (etag, modified, last_update, status, error, feed_id),
        )

    def insert_article(
        self,
        *,
        article_hash: str,
        feed_id: int,
        url: str,
        title: str,
        published: datetime,
        author: str | None = None,
        description: str | None = None,
    ) -> bool:
        now_iso = datetime.now(UTC).isoformat()
        pub_utc = published.astimezone(UTC)
        cur = self.conn.execute(
            """
            INSERT OR IGNORE INTO articles
                (hash, feed_id, url, title, published, article_day, author, description, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                article_hash,
                feed_id,
                url,
                title,
                pub_utc.isoformat(),
                pub_utc.date().isoformat(),
                author,
                description,
                now_iso,
            ),
        )
        return cur.rowcount > 0

    def get_articles_to_extract(self, limit: int | None = None, max_errors: int = 2) -> list[sqlite3.Row]:
        q = """
            SELECT hash, url, title, description
            FROM articles
            WHERE flag_extracted = 0 AND errors < ?
            ORDER BY published DESC
        """
        params: list[object] = [max_errors]
        if limit is not None:
            q += " LIMIT ?"
            params.append(limit)
        return self.conn.execute(q, params).fetchall()

    def mark_article_extracted(
        self,
        article_hash: str,
        *,
        content: str,
        method: str,
        img_url: str | None = None,
    ) -> None:
        self.conn.execute(
            """
            UPDATE articles
            SET content = ?, extraction_method = ?, img_url = COALESCE(?, img_url), flag_extracted = 1
            WHERE hash = ?
            """,
            (content, method, img_url, article_hash),
        )

    def mark_article_extract_error(self, article_hash: str) -> None:
        self.conn.execute(
            "UPDATE articles SET errors = errors + 1 WHERE hash = ?",
            (article_hash,),
        )

    def get_articles_to_analyze(self, reanalyze: bool = False) -> list[sqlite3.Row]:
        if reanalyze:
            return self.conn.execute(
                """
                SELECT hash, feed_id, title, description, content, article_day
                FROM articles
                ORDER BY published DESC
                """
            ).fetchall()
        return self.conn.execute(
            """
            SELECT hash, feed_id, title, description, content, article_day
            FROM articles
            WHERE flag_analyzed = 0
            ORDER BY published DESC
            """
        ).fetchall()

    def save_article_matches(
        self,
        article_hash: str,
        feed_id: int,
        article_day: str,
        matches: Iterable[CountryMatch],
    ) -> None:
        self.conn.execute("DELETE FROM article_country WHERE article_hash = ?", (article_hash,))
        rows = [
            (
                article_hash,
                m.iso3,
                article_day,
                feed_id,
                m.title_mentions,
                m.body_mentions,
                m.total_mentions,
                m.weighted_mentions,
                m.frequency,
                1 if m.in_title else 0,
                1 if m.is_substantive else 0,
            )
            for m in matches
        ]
        if rows:
            self.conn.executemany(
                """
                INSERT INTO article_country (
                    article_hash, country_iso3, article_day, feed_id,
                    title_mentions, body_mentions, total_mentions,
                    weighted_mentions, frequency, in_title, is_substantive
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )
        self.conn.execute("UPDATE articles SET flag_analyzed = 1 WHERE hash = ?", (article_hash,))

    def fetch_signals(self, since_day: date | None = None) -> list[ArticleCountrySignal]:
        q = """
            SELECT
                ac.article_hash,
                ac.article_day,
                ac.country_iso3,
                f.publisher,
                f.region AS feed_region,
                f.origin_country,
                ac.frequency,
                ac.in_title,
                ac.is_substantive
            FROM article_country ac
            JOIN feeds f ON f.feed_id = ac.feed_id
            WHERE ac.is_substantive = 1
        """
        params: list[object] = []
        if since_day is not None:
            q += " AND ac.article_day >= ?"
            params.append(since_day.isoformat())
        rows = self.conn.execute(q, params).fetchall()
        return [
            ArticleCountrySignal(
                article_hash=r["article_hash"],
                article_day=date.fromisoformat(r["article_day"]),
                country_iso3=r["country_iso3"],
                publisher=r["publisher"],
                feed_region=r["feed_region"],
                origin_country=r["origin_country"],
                frequency=float(r["frequency"]),
                in_title=bool(r["in_title"]),
                is_substantive=bool(r["is_substantive"]),
            )
            for r in rows
        ]

    def fetch_latest_article_day(self) -> date | None:
        row = self.conn.execute(
            "SELECT MAX(article_day) AS max_day FROM article_country WHERE is_substantive = 1"
        ).fetchone()
        if row and row["max_day"]:
            return date.fromisoformat(row["max_day"])
        return None

    def fetch_active_days(self) -> list[date]:
        rows = self.conn.execute(
            """
            SELECT DISTINCT article_day
            FROM article_country
            WHERE is_substantive = 1
            ORDER BY article_day ASC
            """
        ).fetchall()
        return [date.fromisoformat(r["article_day"]) for r in rows]

    def _hydrate_headlines(self, rows: list[sqlite3.Row]) -> list[dict]:
        if not rows:
            return []

        hashes = [r["hash"] for r in rows]
        placeholders = ",".join("?" for _ in hashes)
        c_rows = self.conn.execute(
            f"""
            SELECT ac.article_hash, ac.country_iso3, c.name, ac.in_title, ac.frequency
            FROM article_country ac
            JOIN countries c ON c.iso3 = ac.country_iso3
            WHERE ac.is_substantive = 1 AND ac.article_hash IN ({placeholders})
            ORDER BY ac.weighted_mentions DESC
            """,
            hashes,
        ).fetchall()

        by_hash: dict[str, list[dict]] = {}
        for cr in c_rows:
            by_hash.setdefault(cr["article_hash"], []).append(
                {
                    "iso3": cr["country_iso3"],
                    "name": cr["name"],
                    "in_title": bool(cr["in_title"]),
                    "frequency": round(float(cr["frequency"]), 3),
                }
            )

        headlines = []
        for r in rows:
            desc = (r["description"] or "").strip()
            if len(desc) > 220:
                desc = desc[:217].rsplit(" ", 1)[0] + "..."
            headlines.append(
                {
                    "id": r["hash"][:12],
                    "title": r["title"],
                    "url": r["url"],
                    "published": r["published"],
                    "day": r["article_day"],
                    "source": r["source_name"],
                    "publisher": r["publisher"],
                    "region": r["feed_region"],
                    "origin_country": r["origin_country"],
                    "summary": desc,
                    "countries": by_hash.get(r["hash"], []),
                }
            )
        return headlines

    def fetch_recent_headlines(
        self,
        limit: int = 600,
        *,
        ensure_since_day: date | None = None,
        min_per_country: int = 3,
    ) -> list[dict]:
        rows = self.conn.execute(
            """
            SELECT
                a.hash,
                a.title,
                a.url,
                a.published,
                a.article_day,
                a.description,
                f.name AS source_name,
                f.publisher,
                f.region AS feed_region,
                f.origin_country
            FROM articles a
            JOIN feeds f ON f.feed_id = a.feed_id
            WHERE EXISTS (
                SELECT 1 FROM article_country ac
                WHERE ac.article_hash = a.hash AND ac.is_substantive = 1
            )
            ORDER BY a.published DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()

        seen_hashes = {r["hash"] for r in rows}

        # Guarantee every ranked country in the window has clickable headlines even when
        # high-volume outlets push older long-tail countries past the global limit.
        if ensure_since_day is not None and min_per_country > 0:
            extra_rows = self.conn.execute(
                """
                WITH ranked AS (
                    SELECT
                        a.hash,
                        a.title,
                        a.url,
                        a.published,
                        a.article_day,
                        a.description,
                        f.name AS source_name,
                        f.publisher,
                        f.region AS feed_region,
                        f.origin_country,
                        ROW_NUMBER() OVER (
                            PARTITION BY ac.country_iso3
                            ORDER BY a.published DESC
                        ) AS rn
                    FROM article_country ac
                    JOIN articles a ON a.hash = ac.article_hash
                    JOIN feeds f ON f.feed_id = a.feed_id
                    WHERE ac.is_substantive = 1 AND ac.article_day >= ?
                )
                SELECT
                    hash, title, url, published, article_day, description,
                    source_name, publisher, feed_region, origin_country
                FROM ranked
                WHERE rn <= ?
                ORDER BY published DESC
                """,
                (ensure_since_day.isoformat(), min_per_country),
            ).fetchall()
            for er in extra_rows:
                if er["hash"] not in seen_hashes:
                    seen_hashes.add(er["hash"])
                    rows.append(er)

            rows.sort(key=lambda r: r["published"], reverse=True)

        return self._hydrate_headlines(rows)

    def fetch_headlines_for_day(self, day: date, limit: int = 500) -> list[dict]:
        rows = self.conn.execute(
            """
            SELECT
                a.hash,
                a.title,
                a.url,
                a.published,
                a.article_day,
                a.description,
                f.name AS source_name,
                f.publisher,
                f.region AS feed_region,
                f.origin_country
            FROM articles a
            JOIN feeds f ON f.feed_id = a.feed_id
            WHERE a.article_day = ?
              AND EXISTS (
                SELECT 1 FROM article_country ac
                WHERE ac.article_hash = a.hash AND ac.is_substantive = 1
            )
            ORDER BY a.published DESC
            LIMIT ?
            """,
            (day.isoformat(), limit),
        ).fetchall()
        return self._hydrate_headlines(rows)

    def fetch_source_stats(self) -> list[dict]:
        rows = self.conn.execute(
            """
            SELECT
                f.feed_id,
                f.name,
                f.publisher,
                f.url,
                f.region,
                f.origin_country,
                f.topic,
                f.active,
                f.last_update,
                f.last_status,
                f.last_error,
                COUNT(DISTINCT a.hash) AS total_articles,
                COUNT(DISTINCT CASE
                    WHEN a.flag_extracted = 1 AND a.extraction_method = 'trafilatura'
                    THEN a.hash
                END) AS full_extracted,
                COUNT(DISTINCT ac.country_iso3) AS countries_mentioned
            FROM feeds f
            LEFT JOIN articles a ON a.feed_id = f.feed_id
            LEFT JOIN article_country ac ON ac.article_hash = a.hash AND ac.is_substantive = 1
            WHERE f.active = 1
            GROUP BY f.feed_id
            ORDER BY total_articles DESC, f.name ASC
            """
        ).fetchall()
        return [dict(r) for r in rows]

    def summary_counts(self) -> dict[str, int]:
        total_articles = self.conn.execute("SELECT COUNT(*) FROM articles").fetchone()[0]
        analyzed_articles = self.conn.execute("SELECT COUNT(*) FROM articles WHERE flag_analyzed = 1").fetchone()[0]
        active_feeds = self.conn.execute("SELECT COUNT(*) FROM feeds WHERE active = 1").fetchone()[0]
        active_publishers = self.conn.execute(
            "SELECT COUNT(DISTINCT publisher) FROM feeds WHERE active = 1"
        ).fetchone()[0]
        countries_covered = self.conn.execute(
            "SELECT COUNT(DISTINCT country_iso3) FROM article_country WHERE is_substantive = 1"
        ).fetchone()[0]
        return {
            "total_articles": total_articles,
            "analyzed_articles": analyzed_articles,
            "active_feeds": active_feeds,
            "active_publishers": active_publishers,
            "countries_covered": countries_covered,
        }

"""Mathematical scoring engine for The Newsroom (2026 model).

Fixes the legacy bugs:
- No integer division truncation on source counts (previously `sources / 2` zeroed out 1-source countries)
- Per-country `in_title` salience boost (previously leaked across countries and ignored in score)
- Independent publisher deduplication (multiple feeds from BBC/DW count as 1 publisher)
- Mild home-country dampening (`0.65`) to prevent prolific domestic outlets from skewing global spotlight
- Sublinear article volume scaling (`ln(1 + A)`) with publisher & regional consensus multipliers
- Exponential recency decay (3-day half-life) for rolling 7-day and 30-day rankings
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, timedelta

TITLE_BOOST = 0.50
HOME_ORIGIN_DAMPENING = 0.65
REGION_BREADTH_BONUS = 0.25
HALF_LIFE_DAYS = 3.0


@dataclass(frozen=True)
class ArticleCountrySignal:
    article_hash: str
    article_day: date
    country_iso3: str
    publisher: str
    feed_region: str
    origin_country: str
    frequency: float
    in_title: bool
    is_substantive: bool


@dataclass(frozen=True)
class DailyCountryMetric:
    day: date
    iso3: str
    score: float
    weighted_articles: float
    articles_count: int
    publishers_count: int
    regions_count: int
    headline_count: int
    international_articles: int


@dataclass(frozen=True)
class RankedCountry:
    iso3: str
    score: float
    share_pct: float
    articles_count: int
    publishers_count: int
    regions_count: int
    headline_count: int
    international_ratio: float
    trend_pct: float | None


def article_contribution(
    frequency: float,
    in_title: bool,
    origin_country: str,
    country_iso3: str,
) -> float:
    """Compute a single article's relevance-weighted contribution to a country."""
    if frequency <= 0:
        return 0.0
    title_mult = 1.0 + (TITLE_BOOST if in_title else 0.0)
    origin_mult = HOME_ORIGIN_DAMPENING if origin_country == country_iso3 else 1.0
    return frequency * title_mult * origin_mult


def daily_spotlight_score(
    weighted_articles: float,
    publishers_count: int,
    regions_count: int,
) -> float:
    """Compute a country's daily Spotlight Score.

    Formula:
        score = ln(1 + A) * (1 + ln(1 + S)) * (1 + 0.25 * max(0, R - 1))

    Where:
        A = sum of relevance-weighted article contributions
        S = distinct independent publishers covering the country
        R = distinct publisher regions covering the country
    """
    if weighted_articles <= 0 or publishers_count <= 0:
        return 0.0
    volume_term = math.log1p(weighted_articles)
    source_term = 1.0 + math.log1p(publishers_count)
    breadth_term = 1.0 + REGION_BREADTH_BONUS * max(0, regions_count - 1)
    return round(volume_term * source_term * breadth_term, 4)


def compute_daily_metrics(
    signals: Iterable[ArticleCountrySignal],
) -> list[DailyCountryMetric]:
    """Aggregate substantive per-article signals into daily country scores."""
    buckets: dict[tuple[date, str], list[ArticleCountrySignal]] = defaultdict(list)
    for sig in signals:
        if sig.is_substantive:
            buckets[(sig.article_day, sig.country_iso3)].append(sig)

    metrics: list[DailyCountryMetric] = []
    for (day, iso3), items in sorted(buckets.items()):
        # Deduplicate by article_hash defensively
        by_article: dict[str, ArticleCountrySignal] = {}
        for item in items:
            by_article[item.article_hash] = item

        deduped = list(by_article.values())
        weighted_articles = sum(
            article_contribution(item.frequency, item.in_title, item.origin_country, item.country_iso3)
            for item in deduped
        )
        publishers = {item.publisher for item in deduped if item.publisher}
        regions = {item.feed_region for item in deduped if item.feed_region}
        headline_count = sum(1 for item in deduped if item.in_title)
        intl_articles = sum(1 for item in deduped if item.origin_country != item.country_iso3)

        score = daily_spotlight_score(weighted_articles, len(publishers), len(regions))
        metrics.append(
            DailyCountryMetric(
                day=day,
                iso3=iso3,
                score=score,
                weighted_articles=round(weighted_articles, 4),
                articles_count=len(deduped),
                publishers_count=len(publishers),
                regions_count=len(regions),
                headline_count=headline_count,
                international_articles=intl_articles,
            )
        )
    return metrics


def decay_weight(days_ago: int, half_life: float = HALF_LIFE_DAYS) -> float:
    """Exponential recency decay weight: 2^(-days_ago / half_life)."""
    if days_ago <= 0:
        return 1.0
    return math.pow(2.0, -days_ago / half_life)


def compute_window_rankings(
    signals: Iterable[ArticleCountrySignal],
    daily_metrics: Iterable[DailyCountryMetric],
    reference_day: date,
    window_days: int = 7,
    use_decay: bool = True,
) -> list[RankedCountry]:
    """Rank countries over [reference_day - window_days + 1 .. reference_day]."""
    start_day = reference_day - timedelta(days=window_days - 1)
    prior_start = start_day - timedelta(days=window_days)

    score_by_country: dict[str, float] = defaultdict(float)
    prior_score_by_country: dict[str, float] = defaultdict(float)

    for m in daily_metrics:
        if start_day <= m.day <= reference_day:
            age = (reference_day - m.day).days
            w = decay_weight(age) if use_decay else 1.0
            score_by_country[m.iso3] += m.score * w
        elif prior_start <= m.day < start_day:
            age = (start_day - timedelta(days=1) - m.day).days
            w = decay_weight(age) if use_decay else 1.0
            prior_score_by_country[m.iso3] += m.score * w

    # Window-level unique counts from signals
    articles_by_country: dict[str, set[str]] = defaultdict(set)
    publishers_by_country: dict[str, set[str]] = defaultdict(set)
    regions_by_country: dict[str, set[str]] = defaultdict(set)
    headlines_by_country: dict[str, set[str]] = defaultdict(set)
    intl_by_country: dict[str, set[str]] = defaultdict(set)

    for sig in signals:
        if not sig.is_substantive:
            continue
        if start_day <= sig.article_day <= reference_day:
            iso = sig.country_iso3
            articles_by_country[iso].add(sig.article_hash)
            if sig.publisher:
                publishers_by_country[iso].add(sig.publisher)
            if sig.feed_region:
                regions_by_country[iso].add(sig.feed_region)
            if sig.in_title:
                headlines_by_country[iso].add(sig.article_hash)
            if sig.origin_country != iso:
                intl_by_country[iso].add(sig.article_hash)

    total_score = sum(score_by_country.values())
    ranked: list[RankedCountry] = []
    for iso, sc in score_by_country.items():
        if sc <= 0:
            continue
        n_art = len(articles_by_country[iso])
        n_intl = len(intl_by_country[iso])
        prior = prior_score_by_country.get(iso, 0.0)
        trend_pct: float | None = None
        if prior > 0.25:
            trend_pct = round(((sc - prior) / prior) * 100.0, 1)

        ranked.append(
            RankedCountry(
                iso3=iso,
                score=round(sc, 2),
                share_pct=round((sc / total_score) * 100.0, 2) if total_score > 0 else 0.0,
                articles_count=n_art,
                publishers_count=len(publishers_by_country[iso]),
                regions_count=len(regions_by_country[iso]),
                headline_count=len(headlines_by_country[iso]),
                international_ratio=round(n_intl / n_art, 3) if n_art > 0 else 0.0,
                trend_pct=trend_pct,
            )
        )

    ranked.sort(key=lambda r: (r.score, r.publishers_count, r.articles_count), reverse=True)
    return ranked


def compute_cooccurrence_edges(
    signals: Iterable[ArticleCountrySignal],
    reference_day: date,
    window_days: int = 7,
    top_countries: set[str] | None = None,
    min_shared: int = 2,
) -> list[dict]:
    """Compute bilateral country co-occurrence edges over the window."""
    start_day = reference_day - timedelta(days=window_days - 1)
    by_article: dict[str, set[str]] = defaultdict(set)
    for sig in signals:
        if not sig.is_substantive:
            continue
        if start_day <= sig.article_day <= reference_day and (
            top_countries is None or sig.country_iso3 in top_countries
        ):
            by_article[sig.article_hash].add(sig.country_iso3)

    pair_counts: dict[tuple[str, str], int] = defaultdict(int)
    country_counts: dict[str, int] = defaultdict(int)
    for countries in by_article.values():
        for c in countries:
            country_counts[c] += 1
        ordered = sorted(countries)
        for i in range(len(ordered)):
            for j in range(i + 1, len(ordered)):
                pair_counts[(ordered[i], ordered[j])] += 1

    edges: list[dict] = []
    for (a, b), count in pair_counts.items():
        if count < min_shared:
            continue
        union = country_counts[a] + country_counts[b] - count
        jaccard = round(count / union, 4) if union > 0 else 0.0
        edges.append(
            {
                "source": a,
                "target": b,
                "count": count,
                "strength": jaccard,
            }
        )
    edges.sort(key=lambda e: (e["count"], e["strength"]), reverse=True)
    return edges

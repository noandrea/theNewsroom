"""Tests for the 2026 mathematical Spotlight Scoring model."""

from datetime import date

import pytest

from newsroom.scoring import (
    ArticleCountrySignal,
    article_contribution,
    compute_blindspot_candidates,
    compute_cooccurrence_edges,
    compute_daily_metrics,
    compute_perspective_rankings,
    compute_window_rankings,
    daily_spotlight_score,
    decay_weight,
)


def _sig(
    h: str,
    d: date,
    iso: str,
    pub: str = "bbc",
    region: str = "EU",
    origin: str = "GBR",
    freq: float = 0.8,
    in_title: bool = True,
) -> ArticleCountrySignal:
    return ArticleCountrySignal(
        article_hash=h,
        article_day=d,
        country_iso3=iso,
        publisher=pub,
        feed_region=region,
        origin_country=origin,
        frequency=freq,
        in_title=in_title,
        is_substantive=True,
    )


def test_single_source_is_never_zeroed_out():
    score = daily_spotlight_score(weighted_articles=1.0, publishers_count=1, regions_count=1)
    assert score > 0.0
    # More publishers strictly increases score
    score_2 = daily_spotlight_score(weighted_articles=1.0, publishers_count=2, regions_count=1)
    score_3 = daily_spotlight_score(weighted_articles=1.0, publishers_count=3, regions_count=1)
    assert score < score_2 < score_3


def test_home_origin_dampening_and_title_boost():
    intl_headline = article_contribution(1.0, in_title=True, origin_country="GBR", country_iso3="DEU")
    home_headline = article_contribution(1.0, in_title=True, origin_country="DEU", country_iso3="DEU")
    intl_body_only = article_contribution(1.0, in_title=False, origin_country="GBR", country_iso3="DEU")
    assert intl_headline > home_headline > 0
    assert intl_headline > intl_body_only > 0


def test_publisher_deduplication_and_region_breadth():
    day = date(2026, 12, 8)
    # Two articles from same publisher (e.g. BBC World + BBC Africa) -> 1 publisher, 1 region
    same_pub = [
        _sig("a1", day, "ETH", pub="bbc", region="EU", origin="GBR"),
        _sig("a2", day, "ETH", pub="bbc", region="EU", origin="GBR"),
    ]
    # Two articles from two distinct publishers in two continents -> 2 publishers, 2 regions
    diff_pub = [
        _sig("b1", day, "KEN", pub="bbc", region="EU", origin="GBR"),
        _sig("b2", day, "KEN", pub="aljazeera", region="ME", origin="QAT"),
    ]
    metrics = {m.iso3: m for m in compute_daily_metrics(same_pub + diff_pub)}
    assert metrics["ETH"].publishers_count == 1
    assert metrics["KEN"].publishers_count == 2
    assert metrics["KEN"].regions_count == 2
    assert metrics["KEN"].score > metrics["ETH"].score


def test_exponential_recency_decay():
    assert decay_weight(0) == pytest.approx(1.0)
    assert decay_weight(3) == pytest.approx(0.5)
    assert decay_weight(6) == pytest.approx(0.25)

    ref = date(2026, 12, 8)
    signals = [
        _sig("today1", ref, "DEU", pub="bbc", region="EU"),
        _sig("old1", date(2026, 12, 2), "FRA", pub="bbc", region="EU"),
    ]
    daily = compute_daily_metrics(signals)
    ranked = compute_window_rankings(signals, daily, reference_day=ref, window_days=7, use_decay=True)
    assert ranked[0].iso3 == "DEU"
    assert ranked[1].iso3 == "FRA"
    assert ranked[0].score > ranked[1].score * 3.5


def test_cooccurrence_edges():
    day = date(2026, 12, 8)
    signals = [
        _sig("a1", day, "USA"),
        _sig("a1", day, "CHN"),
        _sig("a2", day, "USA"),
        _sig("a2", day, "CHN"),
        _sig("a3", day, "USA"),
    ]
    edges = compute_cooccurrence_edges(signals, reference_day=day, window_days=7, min_shared=2)
    assert len(edges) == 1
    assert edges[0]["source"] == "CHN"
    assert edges[0]["target"] == "USA"
    assert edges[0]["count"] == 2
    assert edges[0]["strength"] == pytest.approx(2 / 3, rel=1e-3)


def test_perspective_lenses_and_blindspot_detection():
    day = date(2026, 12, 8)
    signals = [
        # Sudan covered heavily by African & Middle East outlets, 0 in EU/NA
        _sig("s1", day, "SDN", pub="africanews", region="AF", origin="COG"),
        _sig("s2", day, "SDN", pub="allafrica", region="AF", origin="ZAF"),
        _sig("s3", day, "SDN", pub="aljazeera", region="ME", origin="QAT"),
        # Germany covered by European & US outlets
        _sig("g1", day, "DEU", pub="bbc", region="EU", origin="GBR"),
        _sig("g2", day, "DEU", pub="nytimes", region="NA", origin="USA"),
    ]
    perspectives = compute_perspective_rankings(signals, reference_day=day, window_days=7)
    assert perspectives["AF"][0].iso3 == "SDN"
    assert perspectives["EU"][0].iso3 == "DEU"

    daily = compute_daily_metrics(signals)
    ranked_7d = compute_window_rankings(signals, daily, reference_day=day, window_days=7)
    blindspots = compute_blindspot_candidates(signals, ranked_7d, reference_day=day, window_days=7)
    assert len(blindspots) == 1
    assert blindspots[0]["iso3"] == "SDN"
    assert blindspots[0]["western_publishers"] == 0
    assert blindspots[0]["non_western_publishers"] == 3

"""Country mention extraction with longest-match-first regex and stop-phrase filtering."""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

DATA_PATH = Path(__file__).parent / "data" / "countries.json"

TITLE_WEIGHT = 3.0
MIN_SUBSTANTIVE_FREQUENCY = 0.20
MIN_MULTI_MENTION_FREQUENCY = 0.12
MIN_MULTI_MENTION_COUNT = 2


@dataclass(frozen=True)
class CountryInfo:
    iso3: str
    iso2: str
    iso_numeric: str
    name: str
    continent_code: str
    continent: str
    capital: str
    keywords: tuple[str, ...]


@dataclass(frozen=True)
class CountryMatch:
    iso3: str
    title_mentions: int
    body_mentions: int
    total_mentions: int
    weighted_mentions: float
    frequency: float
    in_title: bool
    is_substantive: bool


def load_country_data(path: Path = DATA_PATH) -> tuple[dict[str, CountryInfo], list[str]]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    countries: dict[str, CountryInfo] = {}
    for entry in raw["countries"]:
        info = CountryInfo(
            iso3=entry["iso3"],
            iso2=entry["iso2"],
            iso_numeric=entry.get("iso_numeric", ""),
            name=entry["name"],
            continent_code=entry["continent_code"],
            continent=entry["continent"],
            capital=entry.get("capital", ""),
            keywords=tuple(entry.get("keywords", ())),
        )
        countries[info.iso3] = info
    stop_phrases = list(raw.get("stop_phrases", []))
    return countries, stop_phrases


def _is_mostly_uppercase(text: str) -> bool:
    letters = [ch for ch in text if ch.isalpha()]
    if len(letters) < 12:
        return False
    upper = sum(1 for ch in letters if ch.isupper())
    return (upper / len(letters)) > 0.85


class CountryMatcher:
    """Fast, single-pass, non-overlapping country mention matcher."""

    def __init__(self, data_path: Path = DATA_PATH) -> None:
        self.countries, self.stop_phrases = load_country_data(data_path)
        self._keyword_to_iso: dict[str, str | None] = {}

        # Register stop phrases as None so longest-match-first swallows false positives
        for phrase in self.stop_phrases:
            self._keyword_to_iso[phrase] = None

        # Register country keywords; longer keywords take priority in regex alternation
        for iso3, info in self.countries.items():
            for kw in info.keywords:
                kw_clean = kw.strip()
                if not kw_clean:
                    continue
                # Stop phrases keep priority if identical
                if kw_clean not in self._keyword_to_iso:
                    self._keyword_to_iso[kw_clean] = iso3

        # Sort descending by length so "Papua New Guinea" beats "Guinea",
        # "South Sudan" beats "Sudan", "New Jersey" beats "Jersey", etc.
        terms = sorted(self._keyword_to_iso.keys(), key=len, reverse=True)
        escaped = "|".join(re.escape(term) for term in terms)
        self._pattern = re.compile(rf"(?<![A-Za-z0-9])(?:{escaped})(?![A-Za-z0-9])")

    def _count_text(self, text: str) -> dict[str, int]:
        if not text:
            return {}
        skip_short = _is_mostly_uppercase(text)
        counts: dict[str, int] = {}
        for match in self._pattern.finditer(text):
            token = match.group(0)
            iso3 = self._keyword_to_iso.get(token)
            if iso3 is None:
                continue
            if skip_short and len(token) <= 2:
                continue
            counts[iso3] = counts.get(iso3, 0) + 1
        return counts

    def extract(self, title: str, body: str = "") -> list[CountryMatch]:
        """Extract all country mentions from an article title and body.

        Title mentions carry 3x weight relative to body mentions when computing
        the article's geographic focus share (`frequency`).
        """
        title_counts = self._count_text(title or "")
        body_counts = self._count_text(body or "")

        all_isos = set(title_counts) | set(body_counts)
        if not all_isos:
            return []

        weighted_map: dict[str, float] = {}
        total_weight = 0.0
        for iso3 in all_isos:
            t = title_counts.get(iso3, 0)
            b = body_counts.get(iso3, 0)
            w = TITLE_WEIGHT * t + float(b)
            weighted_map[iso3] = w
            total_weight += w

        if total_weight <= 0:
            return []

        results: list[CountryMatch] = []
        for iso3 in all_isos:
            t = title_counts.get(iso3, 0)
            b = body_counts.get(iso3, 0)
            total = t + b
            w = weighted_map[iso3]
            freq = w / total_weight
            in_title = t > 0
            is_substantive = (
                in_title
                or freq >= MIN_SUBSTANTIVE_FREQUENCY
                or (total >= MIN_MULTI_MENTION_COUNT and freq >= MIN_MULTI_MENTION_FREQUENCY)
            )
            results.append(
                CountryMatch(
                    iso3=iso3,
                    title_mentions=t,
                    body_mentions=b,
                    total_mentions=total,
                    weighted_mentions=round(w, 4),
                    frequency=round(freq, 6),
                    in_title=in_title,
                    is_substantive=is_substantive,
                )
            )

        results.sort(key=lambda m: (m.weighted_mentions, m.title_mentions), reverse=True)
        return results

    def all_countries(self) -> Iterable[CountryInfo]:
        return self.countries.values()

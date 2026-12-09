"""Pure-Python TF-IDF topic extraction and headline story clustering.

Replaces the legacy 2013 NLTK/SciPy prototype with fast, dependency-free NLP:
- `extract_country_topics`: finds top distinctive keywords/bigrams explaining *why*
  each country is in the spotlight (excluding the country's own names/demonyms).
- `cluster_headlines`: groups near-duplicate headlines about the same news event
  across independent publishers using Jaccard + overlap token similarity.
"""

from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from collections.abc import Iterable

TOKEN_RE = re.compile(r"[A-Za-z][A-Za-z0-9'-]{1,}")

STOPWORDS: frozenset[str] = frozenset(
    {
        "a",
        "about",
        "above",
        "across",
        "after",
        "again",
        "against",
        "all",
        "almost",
        "alone",
        "along",
        "already",
        "also",
        "although",
        "always",
        "am",
        "amid",
        "among",
        "an",
        "and",
        "another",
        "any",
        "are",
        "around",
        "as",
        "at",
        "away",
        "back",
        "be",
        "because",
        "been",
        "before",
        "being",
        "below",
        "between",
        "beyond",
        "big",
        "both",
        "but",
        "by",
        "call",
        "calls",
        "can",
        "cannot",
        "case",
        "claims",
        "come",
        "comes",
        "could",
        "country",
        "countries",
        "day",
        "days",
        "dead",
        "deal",
        "did",
        "do",
        "does",
        "doing",
        "done",
        "down",
        "during",
        "each",
        "early",
        "end",
        "even",
        "ever",
        "every",
        "face",
        "faces",
        "far",
        "few",
        "find",
        "first",
        "five",
        "for",
        "former",
        "found",
        "four",
        "from",
        "full",
        "get",
        "gets",
        "give",
        "given",
        "go",
        "goes",
        "going",
        "good",
        "got",
        "government",
        "group",
        "had",
        "has",
        "have",
        "having",
        "he",
        "head",
        "her",
        "here",
        "high",
        "him",
        "his",
        "home",
        "house",
        "how",
        "if",
        "in",
        "into",
        "is",
        "it",
        "its",
        "just",
        "keep",
        "key",
        "know",
        "last",
        "late",
        "latest",
        "lead",
        "leader",
        "leaders",
        "least",
        "left",
        "less",
        "let",
        "like",
        "likely",
        "live",
        "long",
        "look",
        "made",
        "major",
        "make",
        "makes",
        "man",
        "many",
        "may",
        "me",
        "media",
        "men",
        "might",
        "million",
        "minister",
        "month",
        "months",
        "more",
        "most",
        "move",
        "much",
        "must",
        "my",
        "name",
        "named",
        "national",
        "near",
        "need",
        "needs",
        "never",
        "new",
        "news",
        "next",
        "no",
        "not",
        "now",
        "number",
        "of",
        "off",
        "official",
        "officials",
        "old",
        "on",
        "once",
        "one",
        "only",
        "open",
        "or",
        "order",
        "other",
        "our",
        "out",
        "over",
        "own",
        "part",
        "past",
        "people",
        "per",
        "plan",
        "plans",
        "point",
        "power",
        "president",
        "prime",
        "public",
        "put",
        "real",
        "report",
        "reported",
        "reports",
        "right",
        "rights",
        "run",
        "said",
        "same",
        "say",
        "saying",
        "says",
        "second",
        "see",
        "seek",
        "seeks",
        "seen",
        "set",
        "sets",
        "seven",
        "several",
        "she",
        "should",
        "show",
        "shows",
        "side",
        "since",
        "six",
        "so",
        "some",
        "soon",
        "south",
        "north",
        "east",
        "west",
        "state",
        "states",
        "still",
        "stop",
        "story",
        "take",
        "takes",
        "talk",
        "talks",
        "tell",
        "tells",
        "ten",
        "than",
        "that",
        "the",
        "their",
        "them",
        "then",
        "there",
        "these",
        "they",
        "thing",
        "think",
        "third",
        "this",
        "those",
        "though",
        "three",
        "through",
        "time",
        "times",
        "to",
        "today",
        "told",
        "too",
        "top",
        "toward",
        "towards",
        "two",
        "under",
        "up",
        "update",
        "urges",
        "us",
        "use",
        "used",
        "using",
        "very",
        "via",
        "want",
        "wants",
        "was",
        "watch",
        "way",
        "we",
        "week",
        "weeks",
        "well",
        "were",
        "what",
        "when",
        "where",
        "which",
        "while",
        "who",
        "whom",
        "why",
        "will",
        "with",
        "within",
        "without",
        "woman",
        "women",
        "work",
        "world",
        "would",
        "year",
        "years",
        "yet",
        "you",
        "young",
        "your",
    }
)


def tokenize_headline(text: str, extra_stopwords: set[str] | None = None) -> list[str]:
    """Extract normalized lowercase content tokens from a headline."""
    if not text:
        return []
    tokens: list[str] = []
    for raw in TOKEN_RE.findall(text):
        cleaned = raw.strip("'-").lower()
        if cleaned.endswith("'s"):
            cleaned = cleaned[:-2]
        if len(cleaned) < 3 or cleaned.isdigit():
            continue
        if cleaned in STOPWORDS:
            continue
        if extra_stopwords and cleaned in extra_stopwords:
            continue
        tokens.append(cleaned)
    return tokens


def _display_term(term: str, original_casing: Counter[str]) -> str:
    """Preserve readable casing (e.g., 'AfD', 'AI', 'NATO', 'Gaza') when dominant."""
    best = None
    best_count = 0
    for form, count in original_casing.items():
        if form.lower() == term and count > best_count:
            best = form
            best_count = count
    if best and (best.isupper() or any(ch.isupper() for ch in best[1:])):
        return best
    return term


def extract_country_topics(
    headlines: Iterable[dict],
    country_keywords_by_iso: dict[str, Iterable[str]],
    *,
    top_k: int = 4,
) -> dict[str, list[str]]:
    """Compute top distinctive TF-IDF topic keywords per country from headlines."""
    docs_by_iso: dict[str, list[str]] = defaultdict(list)
    casing_by_iso: dict[str, Counter[str]] = defaultdict(Counter)

    # Pre-build per-country self-stopword sets so e.g. Germany doesn't get "germany"/"berlin"
    self_stops: dict[str, set[str]] = {}
    for iso3, kws in country_keywords_by_iso.items():
        words: set[str] = set()
        for kw in kws:
            for part in TOKEN_RE.findall(kw):
                words.add(part.strip("'-").lower())
        self_stops[iso3] = words

    for item in headlines:
        title = item.get("title") or ""
        if not title:
            continue
        raw_forms = [m.strip("'-") for m in TOKEN_RE.findall(title)]
        countries = item.get("countries") or []
        for c in countries:
            iso3 = c["iso3"]
            toks = tokenize_headline(title, extra_stopwords=self_stops.get(iso3))
            if not toks:
                continue
            docs_by_iso[iso3].extend(toks)
            for form in raw_forms:
                clean = form[:-2] if form.lower().endswith("'s") else form
                if len(clean) >= 3:
                    casing_by_iso[iso3][clean] += 1

    if not docs_by_iso:
        return {}

    n_docs = len(docs_by_iso)
    df: Counter[str] = Counter()
    tf_by_iso: dict[str, Counter[str]] = {}
    for iso3, toks in docs_by_iso.items():
        counts = Counter(toks)
        tf_by_iso[iso3] = counts
        for term in counts:
            df[term] += 1

    topics: dict[str, list[str]] = {}
    for iso3, counts in tf_by_iso.items():
        total_toks = sum(counts.values())
        if total_toks == 0:
            continue
        scored: list[tuple[float, int, str]] = []
        for term, cnt in counts.items():
            # Prefer terms that appear in at least 2 headlines when a country has enough coverage
            if total_toks >= 20 and cnt < 2:
                continue
            tf = cnt / total_toks
            idf = math.log((1.0 + n_docs) / (1.0 + df[term])) + 1.0
            score = tf * idf * (1.0 + 0.35 * math.log1p(cnt))
            scored.append((score, cnt, term))

        if not scored:
            # Fallback for single-article countries
            for term, cnt in counts.most_common(top_k):
                idf = math.log((1.0 + n_docs) / (1.0 + df[term])) + 1.0
                scored.append(((cnt / total_toks) * idf, cnt, term))

        scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
        chosen: list[str] = []
        for _, _, term in scored:
            # Avoid near-duplicate stems like "protest" and "protests"
            if any(term.startswith(prev) or prev.startswith(term) for prev in chosen if min(len(term), len(prev)) >= 5):
                continue
            chosen.append(term)
            if len(chosen) >= top_k:
                break

        topics[iso3] = [_display_term(t, casing_by_iso[iso3]) for t in chosen]

    return topics


def cluster_headlines(
    headlines: list[dict],
    *,
    jaccard_threshold: float = 0.28,
    min_shared_tokens: int = 2,
) -> list[dict]:
    """Assign `cluster_id` and `cluster_size` to headlines covering the same story.

    Uses greedy single-linkage matching on normalized title tokens + shared countries
    so multi-publisher coverage of the same event groups together cleanly.
    """
    if not headlines:
        return []

    token_sets: list[set[str]] = [set(tokenize_headline(h.get("title") or "")) for h in headlines]
    country_sets: list[set[str]] = [{c["iso3"] for c in (h.get("countries") or [])} for h in headlines]

    # Maintain clusters as list of (representative_tokens, representative_countries, member_indices)
    clusters: list[tuple[set[str], set[str], list[int]]] = []

    for idx, (toks, c_isos) in enumerate(zip(token_sets, country_sets, strict=True)):
        best_cluster = -1
        best_score = 0.0

        if len(toks) >= 2:
            for c_idx, (c_toks, c_countries, _) in enumerate(clusters):
                if not c_toks:
                    continue
                shared_toks = toks & c_toks
                if len(shared_toks) < min_shared_tokens:
                    continue
                union_len = len(toks | c_toks)
                jaccard = len(shared_toks) / union_len if union_len else 0.0
                overlap = len(shared_toks) / min(len(toks), len(c_toks))
                shared_country = bool(c_isos & c_countries)

                # Two headlines about the same country with >= 3 shared keywords or strong overlap match
                matched = (
                    jaccard >= jaccard_threshold
                    or (shared_country and len(shared_toks) >= 3)
                    or (shared_country and overlap >= 0.50 and len(shared_toks) >= 2)
                )
                if matched:
                    sim = jaccard + (0.15 if shared_country else 0.0)
                    if sim > best_score:
                        best_score = sim
                        best_cluster = c_idx

        if best_cluster >= 0:
            c_toks, c_countries, members = clusters[best_cluster]
            members.append(idx)
            # Keep representative focused on core tokens by only expanding with shared country set
            c_countries.update(c_isos)
        else:
            clusters.append((set(toks), set(c_isos), [idx]))

    enriched = [dict(h) for h in headlines]
    for c_idx, (_, _, members) in enumerate(clusters):
        lead = enriched[members[0]]
        cluster_id = f"c-{lead.get('id', c_idx)}"
        size = len(members)
        publishers = {enriched[m].get("publisher") for m in members if enriched[m].get("publisher")}
        for m in members:
            enriched[m]["cluster_id"] = cluster_id
            enriched[m]["cluster_size"] = size
            enriched[m]["cluster_publishers"] = len(publishers)

    return enriched

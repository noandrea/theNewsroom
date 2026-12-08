"""Tests for CountryMatcher linguistic accuracy and edge cases."""

from newsroom.matcher import CountryMatcher


def test_longest_match_prevents_substring_double_counting():
    matcher = CountryMatcher()
    matches = matcher.extract(
        title="Papua New Guinea and South Sudan sign cooperation pact",
        body="Officials from Papua New Guinea met counterparts from South Sudan and South Korea.",
    )
    isos = {m.iso3 for m in matches}
    assert {"PNG", "SSD", "KOR"} == isos
    assert "GIN" not in isos  # Guinea not falsely matched inside Papua New Guinea
    assert "SDN" not in isos  # Sudan not falsely matched inside South Sudan
    assert "PRK" not in isos  # North Korea not matched


def test_stop_phrases_prevent_false_positives():
    matcher = CountryMatcher()
    matches = matcher.extract(
        title="The Washington Post reports on New Jersey and Latin America",
        body=(
            "According to the South China Morning Post and Times of India, "
            "Michael Jordan visited Georgia Tech in Atlanta, Georgia and flew American Airlines."
        ),
    )
    assert matches == []


def test_case_sensitivity_and_punctuation_boundaries():
    matcher = CountryMatcher()
    matches = matcher.extract(
        title="U.S.-Israeli talks focus on Gaza ceasefire",
        body="They told us that turkey dinner and fine china were served, while U.K. diplomats observed.",
    )
    by_iso = {m.iso3: m for m in matches}
    assert "USA" in by_iso
    assert "ISR" in by_iso
    assert "PSE" in by_iso
    assert "GBR" in by_iso
    assert "TUR" not in by_iso  # lowercase 'turkey' ignored
    assert "CHN" not in by_iso  # lowercase 'china' ignored


def test_in_title_is_isolated_per_country():
    matcher = CountryMatcher()
    matches = matcher.extract(
        title="Germany forms new coalition",
        body="Berlin leaders also discussed trade with France and Italy.",
    )
    by_iso = {m.iso3: m for m in matches}
    assert by_iso["DEU"].in_title is True
    assert by_iso["FRA"].in_title is False
    assert by_iso["ITA"].in_title is False


def test_all_caps_headline_skips_two_letter_pronoun_us():
    matcher = CountryMatcher()
    matches = matcher.extract(
        title="JOIN US FOR THE CLIMATE SUMMIT IN PARIS TODAY",
        body="Delegates gathered in France.",
    )
    by_iso = {m.iso3: m for m in matches}
    assert "USA" not in by_iso
    assert "FRA" in by_iso


def test_modern_2026_country_names_and_aliases():
    matcher = CountryMatcher()
    matches = matcher.extract(
        title="Türkiye and Ukraine talks hosted in Czechia",
        body="Diplomats from Kyiv, Ankara, Prague, Eswatini, and North Macedonia attended.",
    )
    isos = {m.iso3 for m in matches}
    assert {"TUR", "UKR", "CZE", "SWZ", "MKD"} <= isos

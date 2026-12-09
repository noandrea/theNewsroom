"""Tests for pure-Python TF-IDF topic extraction and headline clustering."""

from newsroom.topics import cluster_headlines, extract_country_topics


def test_extract_country_topics_excludes_self_country_names():
    headlines = [
        {
            "title": "AfD to govern German state for first time since WWII",
            "countries": [{"iso3": "DEU"}],
        },
        {
            "title": "Far-right AfD wins coalition vote in Berlin debate",
            "countries": [{"iso3": "DEU"}],
        },
        {
            "title": "US indicts three on smuggling Nvidia chips to China",
            "countries": [{"iso3": "USA"}, {"iso3": "CHN"}],
        },
        {
            "title": "Nvidia agrees to non-public conditions for China chip exports",
            "countries": [{"iso3": "USA"}, {"iso3": "CHN"}],
        },
    ]
    kw_map = {
        "DEU": ["Germany", "German", "Berlin"],
        "USA": ["United States", "US", "American"],
        "CHN": ["China", "Chinese", "Beijing"],
    }
    topics = extract_country_topics(headlines, kw_map, top_k=3)
    deu_lower = [t.lower() for t in topics["DEU"]]
    assert "afd" in deu_lower
    assert "germany" not in deu_lower
    assert "german" not in deu_lower
    assert "berlin" not in deu_lower
    assert "nvidia" in [t.lower() for t in topics["CHN"]]


def test_cluster_headlines_groups_same_event_across_publishers():
    items = [
        {
            "id": "1",
            "title": "UK announces ban on social media for children under 16",
            "publisher": "bbc",
            "countries": [{"iso3": "GBR"}],
        },
        {
            "id": "2",
            "title": "Britain plans social media ban for children under 16",
            "publisher": "guardian",
            "countries": [{"iso3": "GBR"}],
        },
        {
            "id": "3",
            "title": "Kenyan High Court voids health deal with US",
            "publisher": "allafrica",
            "countries": [{"iso3": "KEN"}, {"iso3": "USA"}],
        },
    ]
    clustered = cluster_headlines(items)
    assert clustered[0]["cluster_id"] == clustered[1]["cluster_id"]
    assert clustered[0]["cluster_size"] == 2
    assert clustered[0]["cluster_publishers"] == 2
    assert clustered[2]["cluster_id"] != clustered[0]["cluster_id"]
    assert clustered[2]["cluster_size"] == 1

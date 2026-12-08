PYTHON ?= .venv/bin/python
CLI    ?= .venv/bin/thenewsroom

.PHONY: help setup run fetch extract analyze export stats serve test lint clean

help:
	@echo "Targets: setup run fetch extract analyze export stats serve test lint clean"

setup:
	python3 -m venv .venv
	.venv/bin/pip install --upgrade pip
	.venv/bin/pip install -e ".[dev]"

run:
	$(CLI) run

fetch:
	$(CLI) fetch

extract:
	$(CLI) extract

analyze:
	$(CLI) analyze

export:
	$(CLI) export

stats:
	$(CLI) stats

serve:
	$(CLI) serve --port 8080

test:
	.venv/bin/pytest -v

lint:
	.venv/bin/ruff check newsroom tests thenewsroom.py

clean:
	rm -rf .pytest_cache .ruff_cache build dist *.egg-info

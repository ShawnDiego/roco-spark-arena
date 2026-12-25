PY := .venv/bin/python

.PHONY: install dev run test test-spark

install:
	python3 scripts/bootstrap.py

dev:
	$(PY) -m roco_arena serve --port 8765 --reload

run:
	$(PY) -m roco_arena serve --port 8765

test:
	$(PY) -m pytest -q

test-spark:
	$(PY) -m pytest -q tests/test_spark_api.py

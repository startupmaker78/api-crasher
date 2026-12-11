CREATE TABLE runs (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  benchmark_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'complete', 'partial')),
  allow_public_aggregates INTEGER NOT NULL CHECK (allow_public_aggregates IN (0, 1)),
  results_json TEXT CHECK (results_json IS NULL OR json_valid(results_json))
) STRICT;

CREATE INDEX runs_provider_benchmark_date ON runs (provider, benchmark_id, started_at);

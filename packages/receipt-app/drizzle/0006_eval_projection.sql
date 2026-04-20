CREATE TABLE IF NOT EXISTS eval_run_projection (
  run_id TEXT PRIMARY KEY NOT NULL,
  stream TEXT NOT NULL,
  scenario_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  repo_root TEXT,
  workspace_path TEXT,
  computer_use_session_id TEXT,
  artifacts_root TEXT NOT NULL,
  grounding_path TEXT,
  handoff_path TEXT,
  oracle_path TEXT,
  report_path TEXT,
  summary TEXT,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  scorecard_json TEXT,
  failure_categories_json TEXT NOT NULL,
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS eval_run_projection_stream_uq
  ON eval_run_projection(stream);

CREATE INDEX IF NOT EXISTS eval_run_projection_status_idx
  ON eval_run_projection(status, updated_at);

CREATE INDEX IF NOT EXISTS eval_run_projection_scenario_idx
  ON eval_run_projection(scenario_id, updated_at);

CREATE INDEX IF NOT EXISTS eval_run_projection_kind_idx
  ON eval_run_projection(kind, updated_at);

CREATE TABLE IF NOT EXISTS computer_use_session_projection (
  session_id TEXT PRIMARY KEY NOT NULL,
  stream TEXT NOT NULL,
  run_id TEXT,
  scenario_id TEXT,
  status TEXT NOT NULL,
  current_state_id TEXT,
  current_url TEXT,
  latest_screenshot_path TEXT,
  latest_text_json TEXT NOT NULL,
  assertions_json TEXT NOT NULL,
  action_count INTEGER NOT NULL,
  wrong_page_count INTEGER NOT NULL,
  retry_count INTEGER NOT NULL,
  unnecessary_navigation_count INTEGER NOT NULL,
  recovery_count INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER,
  state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS computer_use_session_projection_stream_uq
  ON computer_use_session_projection(stream);

CREATE INDEX IF NOT EXISTS computer_use_session_projection_status_idx
  ON computer_use_session_projection(status, updated_at);

CREATE INDEX IF NOT EXISTS computer_use_session_projection_run_idx
  ON computer_use_session_projection(run_id, updated_at);

CREATE INDEX IF NOT EXISTS computer_use_session_projection_scenario_idx
  ON computer_use_session_projection(scenario_id, updated_at);

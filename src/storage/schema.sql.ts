export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT,
  agent TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  project_id TEXT,
  model_name TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  total_calls INTEGER NOT NULL DEFAULT 0,
  blocked_calls INTEGER NOT NULL DEFAULT 0,
  warned_calls INTEGER NOT NULL DEFAULT 0,
  loop_alerts INTEGER NOT NULL DEFAULT 0,
  estimated_input_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cached_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_output_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
  budget_limit_usd REAL NOT NULL DEFAULT 5.0,
  extra_calls INTEGER NOT NULL DEFAULT 0,
  extra_budget_usd REAL NOT NULL DEFAULT 0.0,
  active_context_tokens INTEGER NOT NULL DEFAULT 0,
  compact_count INTEGER NOT NULL DEFAULT 0,
  last_compact_warn_tokens INTEGER NOT NULL DEFAULT 0,
  last_compact_marker TEXT,
  transcript_path TEXT,
  is_subagent INTEGER NOT NULL DEFAULT 0,
  parent_session_id TEXT,
  usage_source TEXT NOT NULL DEFAULT 'estimated',
  usage_watermark_json TEXT,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tool_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  tool_call_id TEXT,
  phase TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  action_type TEXT NOT NULL,
  target TEXT NOT NULL,
  normalized_hash TEXT NOT NULL,
  decision TEXT NOT NULL,
  matched_rule_id TEXT,
  reason TEXT,
  is_error INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  estimated_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  tool_event_id INTEGER REFERENCES tool_events(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  severity TEXT NOT NULL,
  rule_id TEXT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS allow_once_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_type TEXT NOT NULL,
  target TEXT NOT NULL,
  normalized_hash TEXT NOT NULL,
  rule_id TEXT,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tool_events_session_time ON tool_events(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tool_events_created ON tool_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tool_events_call_id ON tool_events(session_id, tool_call_id);
CREATE INDEX IF NOT EXISTS idx_tool_events_hash ON tool_events(session_id, normalized_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tool_events_inflight ON tool_events(phase, action_type, completed_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_session_time ON alerts(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_allow_once_lookup ON allow_once_grants(normalized_hash, consumed_at, expires_at);
`;

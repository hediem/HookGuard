import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getGlobalConfigDir } from '../config/loader.js';
import { SCHEMA_SQL } from './schema.sql.js';

export function resolveDatabasePath(explicitPath?: string): string {
  if (explicitPath) return explicitPath;
  if (process.env.HOOKGUARD_DB) return process.env.HOOKGUARD_DB;
  return path.join(getGlobalConfigDir(), 'data.db');
}

function execWithRetry(db: DatabaseSync, sql: string, retries = 8): void {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      db.exec(sql);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < retries && (msg.includes('database is locked') || msg.includes('SQLITE_BUSY'))) {
        // Brief synchronous backoff (5ms..40ms) for cold-start WAL initialization race
        const waitMs = 5 * (attempt + 1);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
        continue;
      }
      throw err;
    }
  }
}

const CURRENT_SCHEMA_VERSION = 6;

export function openDatabase(explicitPath?: string): DatabaseSync {
  const dbPath = resolveDatabasePath(explicitPath);

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  // Set busy_timeout FIRST so WAL mode switch & DDL wait instead of failing immediately
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  const versionRow = db.prepare('PRAGMA user_version;').get() as { user_version?: number } | undefined;
  const schemaVersion = versionRow?.user_version ?? 0;

  if (schemaVersion < CURRENT_SCHEMA_VERSION) {
    execWithRetry(db, 'PRAGMA journal_mode = WAL;');
    const hasSessions = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'")
      .get();
    if (!hasSessions) {
      execWithRetry(db, SCHEMA_SQL);
    } else {
      ensureMigrations(db);
    }
    execWithRetry(db, `PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
  }

  return db;
}

function getColumnNames(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function ensureMigrations(db: DatabaseSync): void {
  const sessionCols = getColumnNames(db, 'sessions');
  if (!sessionCols.has('title')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN title TEXT;');
  }
  if (!sessionCols.has('project_id')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN project_id TEXT;');
    execWithRetry(db, 'CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at DESC);');
  }
  if (!sessionCols.has('model_name')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN model_name TEXT;');
  }
  if (!sessionCols.has('estimated_cached_tokens')) {
    execWithRetry(
      db,
      'ALTER TABLE sessions ADD COLUMN estimated_cached_tokens INTEGER NOT NULL DEFAULT 0;',
    );
  }
  if (!sessionCols.has('usage_source')) {
    execWithRetry(
      db,
      "ALTER TABLE sessions ADD COLUMN usage_source TEXT NOT NULL DEFAULT 'estimated';",
    );
  }
  if (!sessionCols.has('usage_watermark_json')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN usage_watermark_json TEXT;');
  }
  if (!sessionCols.has('extra_calls')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN extra_calls INTEGER NOT NULL DEFAULT 0;');
  }
  if (!sessionCols.has('extra_budget_usd')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN extra_budget_usd REAL NOT NULL DEFAULT 0.0;');
  }
  if (!sessionCols.has('active_context_tokens')) {
    execWithRetry(
      db,
      'ALTER TABLE sessions ADD COLUMN active_context_tokens INTEGER NOT NULL DEFAULT 0;',
    );
  }
  if (!sessionCols.has('compact_count')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN compact_count INTEGER NOT NULL DEFAULT 0;');
  }
  if (!sessionCols.has('last_compact_warn_tokens')) {
    execWithRetry(
      db,
      'ALTER TABLE sessions ADD COLUMN last_compact_warn_tokens INTEGER NOT NULL DEFAULT 0;',
    );
  }
  if (!sessionCols.has('last_compact_marker')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN last_compact_marker TEXT;');
  }
  if (!sessionCols.has('transcript_path')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN transcript_path TEXT;');
  }
  if (!sessionCols.has('is_subagent')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN is_subagent INTEGER NOT NULL DEFAULT 0;');
  }
  if (!sessionCols.has('parent_session_id')) {
    execWithRetry(db, 'ALTER TABLE sessions ADD COLUMN parent_session_id TEXT;');
  }

  const eventCols = getColumnNames(db, 'tool_events');
  if (!eventCols.has('completed_at')) {
    execWithRetry(db, 'ALTER TABLE tool_events ADD COLUMN completed_at INTEGER;');
    execWithRetry(
      db,
      'CREATE INDEX IF NOT EXISTS idx_tool_events_inflight ON tool_events(phase, action_type, completed_at, created_at DESC);',
    );
  }
  execWithRetry(
    db,
    'CREATE INDEX IF NOT EXISTS idx_tool_events_created ON tool_events(created_at DESC);',
  );

  const hasAllowOnce = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'allow_once_grants'")
    .get();
  if (!hasAllowOnce) {
    execWithRetry(
      db,
      `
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
      CREATE INDEX IF NOT EXISTS idx_allow_once_lookup ON allow_once_grants(normalized_hash, consumed_at, expires_at);
      `,
    );
  }

  // Schema v6 data hygiene:
  // 1. Normalize legacy lowercase Windows drive letters ([a-z]:/ or [a-z]:\) on sessions.
  // 2. Purge zero-call ghost sessions created by non-advising PreInvocation checks when no alerts reference them.
  execWithRetry(
    db,
    `
    UPDATE sessions
    SET project_id = UPPER(SUBSTR(project_id, 1, 1)) || SUBSTR(project_id, 2)
    WHERE project_id GLOB '[a-z]:*'
      AND (SUBSTR(project_id, 2, 2) = ':/' OR SUBSTR(project_id, 2, 2) = ':\\');

    UPDATE sessions
    SET workspace_path = UPPER(SUBSTR(workspace_path, 1, 1)) || SUBSTR(workspace_path, 2)
    WHERE workspace_path GLOB '[a-z]:*'
      AND (SUBSTR(workspace_path, 2, 2) = ':/' OR SUBSTR(workspace_path, 2, 2) = ':\\');

    DELETE FROM sessions
    WHERE total_calls = 0
      AND id NOT IN (SELECT DISTINCT session_id FROM alerts WHERE session_id IS NOT NULL);
    `,
  );
}

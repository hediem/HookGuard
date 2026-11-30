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

export function openDatabase(explicitPath?: string): DatabaseSync {
  const dbPath = resolveDatabasePath(explicitPath);

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  // Set busy_timeout FIRST so WAL mode switch & DDL wait instead of failing immediately
  db.exec('PRAGMA busy_timeout = 5000;');
  execWithRetry(db, 'PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  const hasSessions = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'")
    .get();
  if (!hasSessions) {
    execWithRetry(db, SCHEMA_SQL);
  }

  return db;
}

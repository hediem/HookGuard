import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sanitizeSessionTitle } from '../adapters/types.js';

export function resolveAntigravitySummariesDbPath(explicitPath?: string): string | null {
  if (explicitPath) return explicitPath;
  const envPath = process.env.HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB;
  if (envPath !== undefined) {
    const trimmed = envPath.trim();
    if (!trimmed || trimmed.toLowerCase() === 'off' || trimmed === '0') {
      return null;
    }
    return trimmed;
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'conversation_summaries.db');
}

/**
 * Reads official Antigravity sidebar conversation titles from local
 * `~/.gemini/antigravity/conversation_summaries.db` (read-only, <1ms, fail-open).
 *
 * For subagent sessions with an empty title and a `parent_conversation_id`,
 * falls back to `↳ <parent title>` so subagent runs stay recognizable in the dashboard.
 */
export function lookupAntigravityConversationTitles(
  conversationIds: string[],
  explicitDbPath?: string,
): Map<string, string> {
  const result = new Map<string, string>();
  const uniqueIds = Array.from(new Set(conversationIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return result;

  const dbPath = resolveAntigravitySummariesDbPath(explicitDbPath);
  if (!dbPath || !fs.existsSync(dbPath)) return result;

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 200;');

    const placeholders = uniqueIds.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT conversation_id, title, parent_conversation_id FROM conversation_summaries WHERE conversation_id IN (${placeholders})`,
      )
      .all(...uniqueIds) as Array<{
      conversation_id: string;
      title: string | null;
      parent_conversation_id: string | null;
    }>;

    const missingParentLinks: Array<{ id: string; parentId: string }> = [];
    for (const row of rows) {
      const clean = sanitizeSessionTitle(row.title);
      if (clean) {
        result.set(row.conversation_id, clean);
      } else if (row.parent_conversation_id && row.parent_conversation_id.trim()) {
        missingParentLinks.push({
          id: row.conversation_id,
          parentId: row.parent_conversation_id.trim(),
        });
      }
    }

    if (missingParentLinks.length > 0) {
      const parentIds = Array.from(new Set(missingParentLinks.map((item) => item.parentId)));
      const unresolvedParents = parentIds.filter((pid) => !result.has(pid));
      const parentTitleMap = new Map<string, string>(result);

      if (unresolvedParents.length > 0) {
        const parentPlaceholders = unresolvedParents.map(() => '?').join(', ');
        const parentRows = db
          .prepare(
            `SELECT conversation_id, title FROM conversation_summaries WHERE conversation_id IN (${parentPlaceholders})`,
          )
          .all(...unresolvedParents) as Array<{
          conversation_id: string;
          title: string | null;
        }>;
        for (const prow of parentRows) {
          const cleanParent = sanitizeSessionTitle(prow.title);
          if (cleanParent) {
            parentTitleMap.set(prow.conversation_id, cleanParent);
          }
        }
      }

      for (const link of missingParentLinks) {
        const parentTitle = parentTitleMap.get(link.parentId);
        if (parentTitle) {
          const subLabel = sanitizeSessionTitle(`↳ ${parentTitle}`);
          if (subLabel) {
            result.set(link.id, subLabel);
          }
        }
      }
    }
  } catch {
    // Fail open silently if Antigravity DB is locked, absent, or uses a different schema
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }

  return result;
}

export function lookupAntigravityConversationTitle(
  conversationId: string,
  explicitDbPath?: string,
): string | undefined {
  return lookupAntigravityConversationTitles([conversationId], explicitDbPath).get(
    conversationId.trim(),
  );
}

/**
 * Searches Antigravity's local `conversation_summaries.db` for conversations
 * (or unnamed subagent child conversations whose parent title matches) matching `query`.
 * Used for server-side SQLite pagination so search works across official sidebar titles.
 */
export function searchAntigravityConversationIdsByTitle(
  query: string,
  explicitDbPath?: string,
  maxResults = 200,
): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const dbPath = resolveAntigravitySummariesDbPath(explicitDbPath);
  if (!dbPath || !fs.existsSync(dbPath)) return [];

  const escaped = trimmed.replace(/[\\%_]/g, '\\$&');
  const likePattern = `%${escaped}%`;
  const ids = new Set<string>();

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 200;');

    const directRows = db
      .prepare(
        `SELECT conversation_id FROM conversation_summaries WHERE title LIKE ? ESCAPE '\\' LIMIT ?`,
      )
      .all(likePattern, maxResults) as Array<{ conversation_id: string }>;

    for (const row of directRows) {
      if (row.conversation_id) ids.add(row.conversation_id);
    }

    if (ids.size < maxResults) {
      const childRows = db
        .prepare(
          `SELECT cs.conversation_id
           FROM conversation_summaries cs
           JOIN conversation_summaries p ON p.conversation_id = cs.parent_conversation_id
           WHERE (cs.title IS NULL OR cs.title = '')
             AND p.title LIKE ? ESCAPE '\\'
           LIMIT ?`,
        )
        .all(likePattern, maxResults - ids.size) as Array<{ conversation_id: string }>;

      for (const row of childRows) {
        if (row.conversation_id) ids.add(row.conversation_id);
      }
    }
  } catch {
    // Fail open silently
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }

  return Array.from(ids);
}

/**
 * Enriches Antigravity session records in-memory with their latest official
 * sidebar titles from Antigravity's local `conversation_summaries.db` in a single
 * batched read-only query (<1ms).
 */
export function enrichSessionsWithAntigravityTitles<
  T extends { id: string; agent: string; title?: string | null },
>(sessions: T[], explicitDbPath?: string): T[] {
  const agIds = sessions.filter((s) => s.agent === 'antigravity').map((s) => s.id);
  if (agIds.length === 0) return sessions;

  const titleMap = lookupAntigravityConversationTitles(agIds, explicitDbPath);
  if (titleMap.size === 0) return sessions;

  return sessions.map((session) => {
    if (session.agent !== 'antigravity') return session;
    const official = titleMap.get(session.id);
    if (!official || official === session.title) return session;
    return { ...session, title: official };
  });
}

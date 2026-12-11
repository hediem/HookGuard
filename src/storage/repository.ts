import type { DatabaseSync } from 'node:sqlite';
import {
  isBookkeepingOrMetaTool,
  sanitizeSessionTitle,
  type ActionType,
  type Decision,
  type EvaluationAlert,
  type EvaluationResult,
  type NormalizedHookEvent,
} from '../adapters/types.js';
import type { TokenCostEstimate } from '../engine/budget.js';
import type { ActiveInFlightCommand } from '../engine/concurrency.js';
import { computeTargetHash, type HistoricalToolEvent } from '../engine/loop-detector.js';
import { resolveProjectId } from '../utils/project.js';

export interface SessionRecord {
  id: string;
  title?: string | null;
  agent: string;
  workspace_path: string;
  project_id: string | null;
  model_name: string | null;
  status: string;
  total_calls: number;
  blocked_calls: number;
  warned_calls: number;
  loop_alerts: number;
  estimated_input_tokens: number;
  estimated_cached_tokens: number;
  estimated_output_tokens: number;
  estimated_cost_usd: number;
  budget_limit_usd: number;
  extra_calls?: number;
  extra_budget_usd?: number;
  usage_source?: string;
  usage_watermark_json?: string | null;
  started_at: number;
  updated_at: number;
}

export interface ProjectRollup {
  projectId: string;
  laneCount: number;
  activeLanes: number;
  totalCalls: number;
  blockedCalls: number;
  loopAlerts: number;
  estimatedInputTokens: number;
  estimatedCachedTokens: number;
  estimatedOutputTokens: number;
  totalCostUsd: number;
  lastUpdatedAt: number;
}

export interface ToolEventRecord {
  id: number;
  session_id: string;
  tool_call_id: string | null;
  phase: string;
  tool_name: string;
  action_type: string;
  target: string;
  normalized_hash: string;
  decision: string;
  matched_rule_id: string | null;
  reason: string | null;
  is_error: number;
  error_summary: string | null;
  estimated_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
  completed_at: number | null;
  created_at: number;
}

export interface AlertRecord {
  id: number;
  session_id: string;
  tool_event_id: number | null;
  type: string;
  severity: string;
  rule_id: string | null;
  title: string;
  message: string;
  metadata_json: string | null;
  created_at: number;
}

export interface AllowOnceGrantRecord {
  id: number;
  action_type: string;
  target: string;
  normalized_hash: string;
  rule_id: string | null;
  expires_at: number;
  consumed_at: number | null;
  created_at: number;
}

export interface OverviewStats {
  totalSessions: number;
  activeSessions: number;
  totalCalls: number;
  blockedCalls: number;
  warnedCalls: number;
  loopAlerts: number;
  totalCostUsd: number;
  avgLatencyMs: number;
}

export class HookGuardRepository {
  constructor(private readonly db: DatabaseSync) {}

  getSession(sessionId: string): SessionRecord | undefined {
    const stmt = this.db.prepare('SELECT * FROM sessions WHERE id = ?');
    return stmt.get(sessionId) as SessionRecord | undefined;
  }

  listSessions(limit = 50): SessionRecord[] {
    const stmt = this.db.prepare('SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?');
    return stmt.all(limit) as unknown as SessionRecord[];
  }

  getRecentEvents(sessionId: string, limit = 100): HistoricalToolEvent[] {
    const stmt = this.db.prepare(`
      SELECT tool_name, action_type, target, normalized_hash, decision, matched_rule_id, is_error, created_at
      FROM tool_events
      WHERE session_id = ? AND phase = 'pre'
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `);
    const rows = stmt.all(sessionId, limit) as Array<{
      tool_name: string;
      action_type: string;
      target: string;
      normalized_hash: string;
      decision: string;
      matched_rule_id: string | null;
      is_error: number;
      created_at: number;
    }>;

    return rows.map((row) => ({
      toolName: row.tool_name,
      actionType: row.action_type as ActionType,
      target: row.target,
      normalizedHash: row.normalized_hash,
      decision: row.decision as Decision,
      matchedRuleId: row.matched_rule_id,
      isError: row.is_error === 1,
      createdAt: row.created_at,
    }));
  }

  hasAlertType(sessionId: string, type: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM alerts WHERE session_id = ? AND type = ? LIMIT 1')
      .get(sessionId, type);
    return Boolean(row);
  }

  /**
   * Counts non-bookkeeping pre-tool calls in a session so UI/meta tools
   * (update_focus, update_steps, TodoWrite, etc.) do not consume max_calls_per_session.
   */
  getOperationalCallCount(sessionId: string): number {
    const rows = this.db
      .prepare(
        `SELECT tool_name, action_type, target FROM tool_events WHERE session_id = ? AND phase = 'pre'`,
      )
      .all(sessionId) as Array<{ tool_name: string; action_type: string; target: string }>;

    let count = 0;
    for (const row of rows) {
      if (!isBookkeepingOrMetaTool(row.tool_name, row.action_type, row.target)) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Returns true if a turn_limit_warn alert was already emitted for this session
   * at or above the current effective maxCalls limit (prevents repeat spam after session extend).
   */
  hasTurnWarnForLimit(sessionId: string, maxCallsLimit: number): boolean {
    const rows = this.db
      .prepare(
        `SELECT metadata_json FROM alerts WHERE session_id = ? AND type = 'turn_limit_warn' ORDER BY id DESC LIMIT 10`,
      )
      .all(sessionId) as Array<{ metadata_json: string | null }>;

    for (const row of rows) {
      if (!row.metadata_json) return true;
      try {
        const meta = JSON.parse(row.metadata_json) as { maxCalls?: unknown };
        if (typeof meta.maxCalls === 'number' && meta.maxCalls >= maxCallsLimit) {
          return true;
        }
      } catch {
        return true;
      }
    }
    return false;
  }

  getDailySpendUsd(startOfDayMs: number): number {
    const row = this.db
      .prepare(`
        SELECT
          COALESCE((SELECT SUM(estimated_cost_usd) FROM sessions WHERE started_at >= ?), 0.0) +
          COALESCE((
            SELECT SUM(te.estimated_cost_usd)
            FROM tool_events te
            JOIN sessions s ON s.id = te.session_id
            WHERE s.started_at < ? AND te.created_at >= ?
          ), 0.0) AS total
      `)
      .get(startOfDayMs, startOfDayMs, startOfDayMs) as { total: number };
    return Number((row?.total ?? 0).toFixed(6));
  }

  hasDailyAlertSince(type: string, sinceMs: number): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM alerts WHERE type = ? AND created_at >= ? LIMIT 1')
      .get(type, sinceMs);
    return Boolean(row);
  }

  getProjectSpendUsd(projectId: string): number {
    const row = this.db
      .prepare(
        'SELECT COALESCE(SUM(estimated_cost_usd), 0.0) AS total FROM sessions WHERE COALESCE(project_id, workspace_path) = ?',
      )
      .get(projectId) as { total: number };
    return Number((row?.total ?? 0).toFixed(6));
  }

  hasProjectAlert(projectId: string, type: string): boolean {
    const row = this.db
      .prepare(`
        SELECT 1
        FROM alerts a
        JOIN sessions s ON s.id = a.session_id
        WHERE COALESCE(s.project_id, s.workspace_path) = ? AND a.type = ?
        LIMIT 1
      `)
      .get(projectId, type);
    return Boolean(row);
  }

  getActiveInFlightCommands(
    sinceTimestampMs: number,
    excludeSessionId?: string,
  ): ActiveInFlightCommand[] {
    const sql = excludeSessionId
      ? `
        SELECT session_id, target, created_at
        FROM tool_events
        WHERE phase = 'pre'
          AND action_type = 'shell'
          AND decision != 'block'
          AND completed_at IS NULL
          AND created_at >= ?
          AND session_id != ?
        ORDER BY created_at DESC
        LIMIT 50
      `
      : `
        SELECT session_id, target, created_at
        FROM tool_events
        WHERE phase = 'pre'
          AND action_type = 'shell'
          AND decision != 'block'
          AND completed_at IS NULL
          AND created_at >= ?
        ORDER BY created_at DESC
        LIMIT 50
      `;

    const rows = (
      excludeSessionId
        ? this.db.prepare(sql).all(sinceTimestampMs, excludeSessionId)
        : this.db.prepare(sql).all(sinceTimestampMs)
    ) as Array<{ session_id: string; target: string; created_at: number }>;

    return rows.map((r) => ({
      sessionId: r.session_id,
      target: r.target,
      createdAt: r.created_at,
    }));
  }

  listToolEvents(options: { sessionId?: string; decision?: string; limit?: number } = {}): ToolEventRecord[] {
    const limit = options.limit ?? 100;
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (options.sessionId) {
      conditions.push('session_id = ?');
      params.push(options.sessionId);
    }
    if (options.decision) {
      conditions.push('decision = ?');
      params.push(options.decision);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(limit);

    const stmt = this.db.prepare(`
      SELECT * FROM tool_events
      ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `);
    return stmt.all(...params) as unknown as ToolEventRecord[];
  }

  listAlerts(options: { sessionId?: string; type?: string; limit?: number } = {}): AlertRecord[] {
    const limit = options.limit ?? 100;
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (options.sessionId) {
      conditions.push('session_id = ?');
      params.push(options.sessionId);
    }
    if (options.type) {
      conditions.push('type = ?');
      params.push(options.type);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(limit);

    const stmt = this.db.prepare(`
      SELECT * FROM alerts
      ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `);
    return stmt.all(...params) as unknown as AlertRecord[];
  }

  recordPreToolEvent(
    event: NormalizedHookEvent,
    result: EvaluationResult,
    normalizedHash: string,
    budgetLimitUsd: number,
    latencyMs: number,
  ): void {
    const now = event.timestamp;
    const projectId = resolveProjectId(event.cwd);
    const sessionTitle = sanitizeSessionTitle(event.sessionTitle) ?? null;
    const blockedInc = result.decision === 'block' ? 1 : 0;
    const warnedInc = result.decision === 'warn' ? 1 : 0;
    const loopInc = result.alerts.filter(
      (a) => a.type === 'loop_detected' || a.type === 'file_thrash',
    ).length;

    const hasBudgetExceeded = result.alerts.some(
      (a) => a.type === 'budget_exceeded' || a.type === 'turn_limit_exceeded',
    );
    const hasBudgetWarn = result.alerts.some((a) => a.type === 'budget_warn');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.getSession(event.sessionId);
      if (!existing) {
        const initialStatus = hasBudgetExceeded
          ? 'budget_exceeded'
          : hasBudgetWarn
            ? 'budget_warned'
            : 'active';

        this.db
          .prepare(`
            INSERT INTO sessions (
              id, title, agent, workspace_path, project_id, model_name, status,
              total_calls, blocked_calls, warned_calls, loop_alerts,
              estimated_input_tokens, estimated_cached_tokens, estimated_output_tokens, estimated_cost_usd,
              budget_limit_usd, started_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            event.sessionId,
            sessionTitle,
            event.agent,
            event.cwd,
            projectId,
            event.modelName ?? null,
            initialStatus,
            blockedInc,
            warnedInc,
            loopInc,
            result.estimatedInputTokens,
            result.estimatedCachedTokens ?? 0,
            result.estimatedOutputTokens,
            result.estimatedCostUsd,
            budgetLimitUsd,
            now,
            now,
          );
      } else {
        const nextStatus = hasBudgetExceeded
          ? 'budget_exceeded'
          : hasBudgetWarn && existing.status === 'active'
            ? 'budget_warned'
            : existing.status;

        const titleUpdateSql =
          event.sessionTitleAuthoritative && sessionTitle
            ? 'title = ?,'
            : "title = CASE WHEN title IS NULL OR title = '' THEN COALESCE(?, title) ELSE title END,";

        this.db
          .prepare(`
            UPDATE sessions
            SET
              ${titleUpdateSql}
              project_id = COALESCE(project_id, ?),
              model_name = COALESCE(?, model_name),
              status = ?,
              total_calls = total_calls + 1,
              blocked_calls = blocked_calls + ?,
              warned_calls = warned_calls + ?,
              loop_alerts = loop_alerts + ?,
              estimated_input_tokens = estimated_input_tokens + ?,
              estimated_cached_tokens = estimated_cached_tokens + ?,
              estimated_output_tokens = estimated_output_tokens + ?,
              estimated_cost_usd = estimated_cost_usd + ?,
              budget_limit_usd = ?,
              updated_at = ?
            WHERE id = ?
          `)
          .run(
            sessionTitle,
            projectId,
            event.modelName ?? null,
            nextStatus,
            blockedInc,
            warnedInc,
            loopInc,
            result.estimatedInputTokens,
            result.estimatedCachedTokens ?? 0,
            result.estimatedOutputTokens,
            result.estimatedCostUsd,
            budgetLimitUsd,
            now,
            event.sessionId,
          );
      }

      const insertEvent = this.db
        .prepare(`
          INSERT INTO tool_events (
            session_id, tool_call_id, phase, tool_name, action_type, target,
            normalized_hash, decision, matched_rule_id, reason, is_error,
            error_summary, estimated_tokens, estimated_cost_usd, latency_ms, completed_at, created_at
          ) VALUES (?, ?, 'pre', ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?)
        `)
        .run(
          event.sessionId,
          event.toolCallId ?? null,
          event.toolName,
          event.actionType,
          event.target,
          normalizedHash,
          result.decision,
          result.matchedRuleId ?? null,
          result.reason ?? null,
          result.estimatedInputTokens + (result.estimatedCachedTokens ?? 0) + result.estimatedOutputTokens,
          result.estimatedCostUsd,
          latencyMs,
          result.decision === 'block' ? now : null,
          now,
        );

      const toolEventId = Number(insertEvent.lastInsertRowid);

      if (result.alerts.length > 0) {
        const alertStmt = this.db.prepare(`
          INSERT INTO alerts (
            session_id, tool_event_id, type, severity, rule_id, title, message, metadata_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const alert of result.alerts) {
          alertStmt.run(
            event.sessionId,
            toolEventId,
            alert.type,
            alert.severity,
            alert.ruleId ?? null,
            alert.title,
            alert.message,
            alert.metadata ? JSON.stringify(alert.metadata) : null,
            now,
          );
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  recordPostToolEvent(
    event: NormalizedHookEvent,
    normalizedHash: string,
    costEstimate: TokenCostEstimate,
    budgetLimitUsd: number,
    exactUsage?: { watermarkJson: string; replaceSessionTotals?: boolean },
    postAlerts: EvaluationAlert[] = [],
  ): void {
    const now = event.timestamp;
    const projectId = resolveProjectId(event.cwd);
    const sessionTitle = sanitizeSessionTitle(event.sessionTitle) ?? null;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.getSession(event.sessionId);
      if (!existing) {
        this.db
          .prepare(`
            INSERT INTO sessions (
              id, title, agent, workspace_path, project_id, model_name, status,
              total_calls, blocked_calls, warned_calls, loop_alerts,
              estimated_input_tokens, estimated_cached_tokens, estimated_output_tokens, estimated_cost_usd,
              budget_limit_usd, usage_source, usage_watermark_json, started_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'active', 0, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            event.sessionId,
            sessionTitle,
            event.agent,
            event.cwd,
            projectId,
            event.modelName ?? null,
            costEstimate.inputTokens,
            costEstimate.cachedInputTokens,
            costEstimate.outputTokens,
            costEstimate.costUsd,
            budgetLimitUsd,
            exactUsage ? 'exact' : 'estimated',
            exactUsage?.watermarkJson ?? null,
            now,
            now,
          );
      } else if (exactUsage?.replaceSessionTotals) {
        // First exact usage ingestion for a session that previously accumulated estimates:
        // replace estimated totals with exact cumulative totals to avoid double-counting.
        const titleUpdateSql =
          event.sessionTitleAuthoritative && sessionTitle
            ? 'title = ?,'
            : "title = CASE WHEN title IS NULL OR title = '' THEN COALESCE(?, title) ELSE title END,";

        this.db
          .prepare(`
            UPDATE sessions
            SET
              ${titleUpdateSql}
              project_id = COALESCE(project_id, ?),
              estimated_input_tokens = ?,
              estimated_cached_tokens = ?,
              estimated_output_tokens = ?,
              estimated_cost_usd = ?,
              usage_source = 'exact',
              usage_watermark_json = ?,
              updated_at = ?
            WHERE id = ?
          `)
          .run(
            sessionTitle,
            projectId,
            costEstimate.inputTokens,
            costEstimate.cachedInputTokens,
            costEstimate.outputTokens,
            costEstimate.costUsd,
            exactUsage.watermarkJson,
            now,
            event.sessionId,
          );
      } else {
        const titleUpdateSql =
          event.sessionTitleAuthoritative && sessionTitle
            ? 'title = ?,'
            : "title = CASE WHEN title IS NULL OR title = '' THEN COALESCE(?, title) ELSE title END,";

        this.db
          .prepare(`
            UPDATE sessions
            SET
              ${titleUpdateSql}
              project_id = COALESCE(project_id, ?),
              estimated_input_tokens = estimated_input_tokens + ?,
              estimated_cached_tokens = estimated_cached_tokens + ?,
              estimated_output_tokens = estimated_output_tokens + ?,
              estimated_cost_usd = estimated_cost_usd + ?,
              usage_source = CASE WHEN ? IS NOT NULL THEN 'exact' ELSE usage_source END,
              usage_watermark_json = COALESCE(?, usage_watermark_json),
              updated_at = ?
            WHERE id = ?
          `)
          .run(
            sessionTitle,
            projectId,
            costEstimate.inputTokens,
            costEstimate.cachedInputTokens,
            costEstimate.outputTokens,
            costEstimate.costUsd,
            exactUsage?.watermarkJson ?? null,
            exactUsage?.watermarkJson ?? null,
            now,
            event.sessionId,
          );
      }

      // Correlate with matching pre-tool event to attach error status and release concurrency slot
      let updated = 0;
      if (event.toolCallId) {
        const res = this.db
          .prepare(`
            UPDATE tool_events
            SET is_error = ?, error_summary = ?, estimated_tokens = estimated_tokens + ?, estimated_cost_usd = estimated_cost_usd + ?, completed_at = ?
            WHERE session_id = ? AND tool_call_id = ? AND phase = 'pre'
          `)
          .run(
            event.isError ? 1 : 0,
            event.errorSummary ?? null,
            costEstimate.inputTokens + costEstimate.cachedInputTokens + costEstimate.outputTokens,
            costEstimate.costUsd,
            now,
            event.sessionId,
            event.toolCallId,
          );
        updated = Number(res.changes);
      }

      if (updated === 0) {
        // Fallback: update the most recent matching pre event for this session + hash
        const latest = this.db
          .prepare(`
            SELECT id FROM tool_events
            WHERE session_id = ? AND normalized_hash = ? AND phase = 'pre'
            ORDER BY created_at DESC, id DESC
            LIMIT 1
          `)
          .get(event.sessionId, normalizedHash) as { id: number } | undefined;

        if (latest) {
          this.db
            .prepare(`
              UPDATE tool_events
              SET is_error = ?, error_summary = ?, estimated_tokens = estimated_tokens + ?, estimated_cost_usd = estimated_cost_usd + ?, completed_at = ?
              WHERE id = ?
            `)
            .run(
              event.isError ? 1 : 0,
              event.errorSummary ?? null,
              costEstimate.inputTokens + costEstimate.cachedInputTokens + costEstimate.outputTokens,
              costEstimate.costUsd,
              now,
              latest.id,
            );
        } else {
          // Record standalone post event if PreToolUse wasn't captured
          this.db
            .prepare(`
              INSERT INTO tool_events (
                session_id, tool_call_id, phase, tool_name, action_type, target,
                normalized_hash, decision, is_error, error_summary,
                estimated_tokens, estimated_cost_usd, latency_ms, completed_at, created_at
              ) VALUES (?, ?, 'pre', ?, ?, ?, ?, 'allow', ?, ?, ?, ?, 0, ?, ?)
            `)
            .run(
              event.sessionId,
              event.toolCallId ?? null,
              event.toolName,
              event.actionType,
              event.target,
              normalizedHash,
              event.isError ? 1 : 0,
              event.errorSummary ?? null,
              costEstimate.inputTokens + costEstimate.cachedInputTokens + costEstimate.outputTokens,
              costEstimate.costUsd,
              now,
              now,
            );
        }
      }

      if (postAlerts.length > 0) {
        const alertStmt = this.db.prepare(`
          INSERT INTO alerts (
            session_id, tool_event_id, type, severity, rule_id, title, message, metadata_json, created_at
          ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const alert of postAlerts) {
          alertStmt.run(
            event.sessionId,
            alert.type,
            alert.severity,
            alert.ruleId ?? null,
            alert.title,
            alert.message,
            alert.metadata ? JSON.stringify(alert.metadata) : null,
            now,
          );
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  createAllowOnceGrant(options: {
    actionType: ActionType;
    target: string;
    ruleId?: string;
    ttlSeconds?: number;
    now?: number;
  }): AllowOnceGrantRecord {
    const now = options.now ?? Date.now();
    const ttlSeconds = options.ttlSeconds && options.ttlSeconds > 0 ? options.ttlSeconds : 300;
    const expiresAt = now + ttlSeconds * 1000;
    const normalizedHash = computeTargetHash(options.actionType, options.target);

    const insert = this.db
      .prepare(`
        INSERT INTO allow_once_grants (
          action_type, target, normalized_hash, rule_id, expires_at, consumed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?)
      `)
      .run(
        options.actionType,
        options.target.trim(),
        normalizedHash,
        options.ruleId ?? null,
        expiresAt,
        now,
      );

    const id = Number(insert.lastInsertRowid);
    return this.db
      .prepare('SELECT * FROM allow_once_grants WHERE id = ?')
      .get(id) as unknown as AllowOnceGrantRecord;
  }

  consumeAllowOnceGrant(
    actionType: ActionType,
    target: string,
    now: number = Date.now(),
  ): AllowOnceGrantRecord | undefined {
    if (!target) return undefined;
    const normalizedHash = computeTargetHash(actionType, target);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(`
          SELECT * FROM allow_once_grants
          WHERE normalized_hash = ?
            AND consumed_at IS NULL
            AND expires_at >= ?
          ORDER BY id ASC
          LIMIT 1
        `)
        .get(normalizedHash, now) as unknown as AllowOnceGrantRecord | undefined;

      if (!row) {
        this.db.exec('COMMIT');
        return undefined;
      }

      this.db
        .prepare('UPDATE allow_once_grants SET consumed_at = ? WHERE id = ?')
        .run(now, row.id);

      this.db.exec('COMMIT');
      return { ...row, consumed_at: now };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listActiveAllowOnceGrants(now: number = Date.now(), limit = 50): AllowOnceGrantRecord[] {
    return this.db
      .prepare(`
        SELECT * FROM allow_once_grants
        WHERE consumed_at IS NULL AND expires_at >= ?
        ORDER BY expires_at ASC, id DESC
        LIMIT ?
      `)
      .all(now, limit) as unknown as AllowOnceGrantRecord[];
  }

  resolveSessionByIdOrPrefix(sessionIdOrPrefix?: string): SessionRecord | undefined {
    if (!sessionIdOrPrefix || !sessionIdOrPrefix.trim()) {
      return this.listSessions(1)[0];
    }
    const trimmed = sessionIdOrPrefix.trim();
    const exact = this.getSession(trimmed);
    if (exact) return exact;

    return this.db
      .prepare('SELECT * FROM sessions WHERE id LIKE ? ORDER BY updated_at DESC LIMIT 1')
      .get(`${trimmed}%`) as SessionRecord | undefined;
  }

  extendSession(options: {
    sessionId?: string;
    addCalls?: number;
    addBudgetUsd?: number;
    now?: number;
  }): SessionRecord | undefined {
    const addCalls = Math.max(0, Math.trunc(options.addCalls ?? 0));
    const addBudgetUsd = Math.max(0, Number(options.addBudgetUsd ?? 0));
    const now = options.now ?? Date.now();

    const target = this.resolveSessionByIdOrPrefix(options.sessionId);
    if (!target) return undefined;

    this.db
      .prepare(`
        UPDATE sessions
        SET
          extra_calls = COALESCE(extra_calls, 0) + ?,
          extra_budget_usd = COALESCE(extra_budget_usd, 0.0) + ?,
          budget_limit_usd = budget_limit_usd + ?,
          status = CASE WHEN status IN ('budget_exceeded', 'budget_warned') THEN 'active' ELSE status END,
          updated_at = ?
        WHERE id = ?
      `)
      .run(addCalls, addBudgetUsd, addBudgetUsd, now, target.id);

    return this.getSession(target.id);
  }

  pruneOldRecords(olderThanMs: number): {
    deletedSessions: number;
    deletedEvents: number;
    deletedAlerts: number;
    deletedGrants: number;
  } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const alertsRes = this.db
        .prepare('DELETE FROM alerts WHERE session_id IN (SELECT id FROM sessions WHERE updated_at < ?) OR created_at < ?')
        .run(olderThanMs, olderThanMs);
      const eventsRes = this.db
        .prepare('DELETE FROM tool_events WHERE session_id IN (SELECT id FROM sessions WHERE updated_at < ?) OR created_at < ?')
        .run(olderThanMs, olderThanMs);
      const sessionsRes = this.db
        .prepare('DELETE FROM sessions WHERE updated_at < ?')
        .run(olderThanMs);
      const grantsRes = this.db
        .prepare('DELETE FROM allow_once_grants WHERE expires_at < ? OR (consumed_at IS NOT NULL AND consumed_at < ?)')
        .run(olderThanMs, olderThanMs);

      this.db.exec('COMMIT');
      return {
        deletedSessions: Number(sessionsRes.changes),
        deletedEvents: Number(eventsRes.changes),
        deletedAlerts: Number(alertsRes.changes),
        deletedGrants: Number(grantsRes.changes),
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listProjectRollups(limit = 20): ProjectRollup[] {
    const rows = this.db
      .prepare(`
        SELECT
          COALESCE(project_id, workspace_path) as proj_id,
          COUNT(*) as lane_count,
          SUM(CASE WHEN status IN ('active', 'budget_warned') THEN 1 ELSE 0 END) as active_lanes,
          COALESCE(SUM(total_calls), 0) as total_calls,
          COALESCE(SUM(blocked_calls), 0) as blocked_calls,
          COALESCE(SUM(loop_alerts), 0) as loop_alerts,
          COALESCE(SUM(estimated_input_tokens), 0) as est_input_tokens,
          COALESCE(SUM(estimated_cached_tokens), 0) as est_cached_tokens,
          COALESCE(SUM(estimated_output_tokens), 0) as est_output_tokens,
          COALESCE(SUM(estimated_cost_usd), 0.0) as total_cost_usd,
          MAX(updated_at) as last_updated_at
        FROM sessions
        GROUP BY proj_id
        ORDER BY last_updated_at DESC
        LIMIT ?
      `)
      .all(limit) as Array<{
      proj_id: string;
      lane_count: number;
      active_lanes: number | null;
      total_calls: number;
      blocked_calls: number;
      loop_alerts: number;
      est_input_tokens: number;
      est_cached_tokens: number;
      est_output_tokens: number;
      total_cost_usd: number;
      last_updated_at: number;
    }>;

    return rows.map((r) => ({
      projectId: r.proj_id,
      laneCount: r.lane_count,
      activeLanes: r.active_lanes ?? 0,
      totalCalls: r.total_calls,
      blockedCalls: r.blocked_calls,
      loopAlerts: r.loop_alerts,
      estimatedInputTokens: r.est_input_tokens,
      estimatedCachedTokens: r.est_cached_tokens,
      estimatedOutputTokens: r.est_output_tokens,
      totalCostUsd: Number(r.total_cost_usd.toFixed(4)),
      lastUpdatedAt: r.last_updated_at,
    }));
  }

  getOverviewStats(): OverviewStats {
    const sessionStats = this.db
      .prepare(`
        SELECT
          COUNT(*) as total_sessions,
          SUM(CASE WHEN status IN ('active', 'budget_warned') THEN 1 ELSE 0 END) as active_sessions,
          COALESCE(SUM(total_calls), 0) as total_calls,
          COALESCE(SUM(blocked_calls), 0) as blocked_calls,
          COALESCE(SUM(warned_calls), 0) as warned_calls,
          COALESCE(SUM(loop_alerts), 0) as loop_alerts,
          COALESCE(SUM(estimated_cost_usd), 0.0) as total_cost_usd
        FROM sessions
      `)
      .get() as {
      total_sessions: number;
      active_sessions: number | null;
      total_calls: number;
      blocked_calls: number;
      warned_calls: number;
      loop_alerts: number;
      total_cost_usd: number;
    };

    const latencyRow = this.db
      .prepare(`
        SELECT COALESCE(AVG(latency_ms), 0) as avg_latency_ms
        FROM (SELECT latency_ms FROM tool_events WHERE phase = 'pre' ORDER BY id DESC LIMIT 200)
      `)
      .get() as { avg_latency_ms: number };

    return {
      totalSessions: sessionStats.total_sessions,
      activeSessions: sessionStats.active_sessions ?? 0,
      totalCalls: sessionStats.total_calls,
      blockedCalls: sessionStats.blocked_calls,
      warnedCalls: sessionStats.warned_calls,
      loopAlerts: sessionStats.loop_alerts,
      totalCostUsd: Number(sessionStats.total_cost_usd.toFixed(4)),
      avgLatencyMs: Number(latencyRow.avg_latency_ms.toFixed(1)),
    };
  }
}

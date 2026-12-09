import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { getDefaultConfig } from '../src/config/defaults.js';
import { estimateEventCost } from '../src/engine/budget.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';
import { computeTargetHash } from '../src/engine/loop-detector.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';
import {
  getProjectBadgeName,
  getSessionDisplayTitle,
  getSessionTooltip,
} from '../web/src/utils/sessionFormat.js';

function makeEvent(overrides: Partial<NormalizedHookEvent>): NormalizedHookEvent {
  return {
    agent: 'antigravity',
    phase: 'pre',
    sessionId: 'sess-db-1',
    toolCallId: 'call-1',
    toolName: 'run_command',
    actionType: 'shell',
    target: 'pnpm test',
    cwd: '/repo',
    modelName: 'gemini-pro',
    rawInputChars: 50,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('SQLite Storage & Loop/Budget Integration', () => {
  it('persists pre/post events and triggers loop detection after 3 consecutive failures', () => {
    const db = openDatabase(':memory:');
    const repo = new HookGuardRepository(db);
    const config = getDefaultConfig();

    const baseTime = 1_700_000_000_000;

    // Simulate 3 failed executions of "pnpm test"
    for (let i = 0; i < 3; i++) {
      const pre = makeEvent({
        toolCallId: `call-${i}`,
        timestamp: baseTime + i * 2000,
      });
      const session = repo.getSession(pre.sessionId);
      const recent = repo.getRecentEvents(pre.sessionId, 50);
      const res = evaluateHookEvent(pre, config, {
        recentEvents: recent,
        sessionSpentUsd: session?.estimated_cost_usd ?? 0,
        sessionAlreadyWarned: session?.status === 'budget_warned',
      });
      expect(res.decision).toBe('allow');

      const hash = computeTargetHash(pre.actionType, pre.target);
      repo.recordPreToolEvent(pre, res, hash, config.budget.session_limit_usd, 4);

      const post = makeEvent({
        phase: 'post',
        toolCallId: `call-${i}`,
        isError: true,
        errorSummary: 'exit status 1',
        rawOutputChars: 120,
        timestamp: baseTime + i * 2000 + 500,
      });
      repo.recordPostToolEvent(
        post,
        hash,
        estimateEventCost(post, config.budget),
        config.budget.session_limit_usd,
      );
    }

    // 4th attempt should be blocked by Loop Detector
    const fourth = makeEvent({
      toolCallId: 'call-3',
      timestamp: baseTime + 8000,
    });
    const session = repo.getSession(fourth.sessionId);
    const recent = repo.getRecentEvents(fourth.sessionId, 50);
    const fourthRes = evaluateHookEvent(fourth, config, {
      recentEvents: recent,
      sessionSpentUsd: session?.estimated_cost_usd ?? 0,
      sessionAlreadyWarned: session?.status === 'budget_warned',
    });

    expect(fourthRes.decision).toBe('block');
    expect(fourthRes.alerts[0]?.type).toBe('loop_detected');

    repo.recordPreToolEvent(
      fourth,
      fourthRes,
      computeTargetHash(fourth.actionType, fourth.target),
      config.budget.session_limit_usd,
      3,
    );

    const overview = repo.getOverviewStats();
    expect(overview.totalSessions).toBe(1);
    expect(overview.totalCalls).toBe(4);
    expect(overview.blockedCalls).toBe(1);
    expect(overview.loopAlerts).toBe(1);
    expect(overview.totalCostUsd).toBeGreaterThan(0);

    db.close();
  });

  it('auto-migrates legacy sessions table without title column, persists sanitized title once, and formats UI labels cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-title-mig-'));
    const dbPath = path.join(tmpDir, 'legacy.db');

    try {
      // 1. Seed a legacy v0.1/v0.4 sessions table WITHOUT the `title` column
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(`
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          agent TEXT NOT NULL,
          workspace_path TEXT NOT NULL,
          model_name TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          total_calls INTEGER NOT NULL DEFAULT 1,
          blocked_calls INTEGER NOT NULL DEFAULT 0,
          warned_calls INTEGER NOT NULL DEFAULT 0,
          loop_alerts INTEGER NOT NULL DEFAULT 0,
          estimated_input_tokens INTEGER NOT NULL DEFAULT 100,
          estimated_output_tokens INTEGER NOT NULL DEFAULT 20,
          estimated_cost_usd REAL NOT NULL DEFAULT 0.001,
          budget_limit_usd REAL NOT NULL DEFAULT 5.0,
          started_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE tool_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL,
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
          created_at INTEGER NOT NULL
        );
        CREATE TABLE alerts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL,
          tool_event_id INTEGER,
          type TEXT NOT NULL,
          severity TEXT NOT NULL,
          rule_id TEXT,
          title TEXT NOT NULL,
          message TEXT NOT NULL,
          metadata_json TEXT,
          created_at INTEGER NOT NULL
        );
        INSERT INTO sessions (id, agent, workspace_path, started_at, updated_at)
        VALUES ('b0fc5d55-8594-4a4f-a429-d2c6860222c4', 'antigravity', 'C:\\Users\\mosht\\Documents\\github\\HookGuard', 1000, 1000);
      `);
      rawDb.close();

      // 2. openDatabase safely migrates `title` column without losing existing row
      const migratedDb = openDatabase(dbPath);
      try {
        const repo = new HookGuardRepository(migratedDb);
        const legacySession = repo.getSession('b0fc5d55-8594-4a4f-a429-d2c6860222c4')!;
        expect(legacySession).toBeDefined();
        expect(legacySession.title).toBeNull();

        // Legacy session without title renders readable "Project · shortId" and project badge
        expect(getProjectBadgeName(legacySession.workspace_path)).toBe('HookGuard');
        expect(getSessionDisplayTitle(legacySession)).toBe('HookGuard · b0fc5d55');
        expect(getSessionTooltip(legacySession)).toContain('b0fc5d55-8594-4a4f-a429-d2c6860222c4');
        expect(getSessionTooltip(legacySession)).toContain('C:\\Users\\mosht\\Documents\\github\\HookGuard');

        // 3. Subsequent event with multi-line + >70-char sessionTitle backfills sanitized single-line title
        const longPrompt =
          '<USER_REQUEST>\nAdd human-readable session titles and project folder badges\nto BudgetChart and Sessions tab in HookGuard dashboard UI\n</USER_REQUEST>';
        repo.recordPreToolEvent(
          makeEvent({
            sessionId: 'b0fc5d55-8594-4a4f-a429-d2c6860222c4',
            sessionTitle: longPrompt,
            cwd: 'C:\\Users\\mosht\\Documents\\github\\HookGuard',
          }),
          {
            decision: 'allow',
            alerts: [],
            estimatedInputTokens: 500,
            estimatedOutputTokens: 20,
            estimatedCostUsd: 0.002,
          },
          'h1',
          5.0,
          3,
        );

        const titledSession = repo.getSession('b0fc5d55-8594-4a4f-a429-d2c6860222c4')!;
        expect(titledSession.title).toBeTruthy();
        expect(titledSession.title!.includes('\n')).toBe(false);
        expect(Array.from(titledSession.title!).length).toBeLessThanOrEqual(70);
        expect(titledSession.title!.endsWith('…')).toBe(true);
        expect(getSessionDisplayTitle(titledSession)).toBe(titledSession.title);

        // 4. Follow-up short reply ("اوکی ادامه بده") does NOT overwrite the established session title
        const savedTitle = titledSession.title;
        repo.recordPreToolEvent(
          makeEvent({
            sessionId: 'b0fc5d55-8594-4a4f-a429-d2c6860222c4',
            sessionTitle: 'اوکی ادامه بده',
            cwd: 'C:\\Users\\mosht\\Documents\\github\\HookGuard',
          }),
          {
            decision: 'allow',
            alerts: [],
            estimatedInputTokens: 500,
            estimatedOutputTokens: 20,
            estimatedCostUsd: 0.002,
          },
          'h2',
          5.0,
          3,
        );
        expect(repo.getSession('b0fc5d55-8594-4a4f-a429-d2c6860222c4')?.title).toBe(savedTitle);
      } finally {
        migratedDb.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { getDefaultConfig } from '../src/config/defaults.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';
import { computeTargetHash } from '../src/engine/loop-detector.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

const tempDirs: string[] = [];

function makeTempDb(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-v057-'));
  tempDirs.push(dir);
  return { dir, dbPath: path.join(dir, 'data.db') };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeEvent(
  sessionId: string,
  overrides: Partial<NormalizedHookEvent> = {},
): NormalizedHookEvent {
  return {
    agent: 'antigravity',
    phase: 'pre',
    sessionId,
    cwd: process.cwd(),
    toolName: 'read_file',
    actionType: 'file_read',
    target: path.join(process.cwd(), 'src/index.ts'),
    rawInputChars: 120,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

function runPreStep(
  repo: HookGuardRepository,
  event: NormalizedHookEvent,
  sessionLimitUsd: number,
  options?: { warnAtPercent?: number; blockAtPercent?: number; budgetEnabled?: boolean },
) {
  const config = getDefaultConfig();
  config.budget.enabled = options?.budgetEnabled ?? true;
  config.budget.session_limit_usd = sessionLimitUsd;
  config.budget.warn_at_percent = options?.warnAtPercent ?? 80;
  config.budget.block_at_percent = options?.blockAtPercent ?? 100;
  config.budget.max_calls_per_session = 500;
  config.token_misuse.enabled = false;
  config.loop_detection.enabled = false;

  const session = repo.getSession(event.sessionId);
  const result = evaluateHookEvent(event, config, {
    recentEvents: [],
    sessionSpentUsd: session?.estimated_cost_usd ?? 0,
    sessionAlreadyWarned:
      session?.status === 'budget_warned' || session?.status === 'budget_exceeded',
    sessionCallCount: session?.total_calls ?? 0,
    sessionOperationalCallCount: session?.total_calls ?? 0,
    sessionTotalTokens: session
      ? session.estimated_input_tokens +
        session.estimated_cached_tokens +
        session.estimated_output_tokens
      : 0,
  });

  const hash = computeTargetHash(event.actionType, event.target);
  repo.recordPreToolEvent(event, result, hash, sessionLimitUsd, 5);
  return result;
}

describe('v0.5.7 — Budget Status Preservation & Auto-Heal', () => {
  it('keeps sessions.status as budget_warned without emitting duplicate budget_warn alerts across consecutive calls between 80% and 100%', () => {
    const { dbPath } = makeTempDb();
    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const sessionId = 'sess-warn-no-spam';

      // Seed session at $8.50 / $10.00 (85%) with active status
      runPreStep(repo, makeEvent(sessionId, { timestamp: 1_700_000_000_000 }), 10);
      db.prepare(`UPDATE sessions SET estimated_cost_usd = 8.50, status = 'active' WHERE id = ?`).run(
        sessionId,
      );

      // Call 1 above 80%: should emit 1 budget_warn and mark status = 'budget_warned'
      const first = runPreStep(
        repo,
        makeEvent(sessionId, { timestamp: 1_700_000_001_000 }),
        10,
      );
      expect(first.sessionBudgetStatus).toBe('warn');
      expect(first.alerts.filter((a) => a.type === 'budget_warn')).toHaveLength(1);
      expect(repo.getSession(sessionId)?.status).toBe('budget_warned');

      // Next 3 calls still between 80% and 100%: status stays 'budget_warned', 0 new budget_warn alerts
      for (let i = 0; i < 3; i++) {
        const next = runPreStep(
          repo,
          makeEvent(sessionId, { timestamp: 1_700_000_002_000 + i * 1000 }),
          10,
        );
        expect(next.sessionBudgetStatus).toBe('warn');
        expect(next.alerts.filter((a) => a.type === 'budget_warn')).toHaveLength(0);
        expect(repo.getSession(sessionId)?.status).toBe('budget_warned');
      }

      const warnAlerts = repo.listAlerts({ sessionId, type: 'budget_warn', limit: 50 });
      expect(warnAlerts).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('preserves budget_warned and budget_exceeded status when bookkeeping/meta tools execute', () => {
    const { dbPath } = makeTempDb();
    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const sessionId = 'sess-bookkeeping-preserve';

      // Seed session in budget_warned state
      runPreStep(repo, makeEvent(sessionId, { timestamp: 1_700_000_000_000 }), 10);
      db.prepare(
        `UPDATE sessions SET estimated_cost_usd = 8.60, status = 'budget_warned' WHERE id = ?`,
      ).run(sessionId);

      // Bookkeeping tool (TodoWrite) while budget_warned
      const todoRes = runPreStep(
        repo,
        makeEvent(sessionId, {
          toolName: 'TodoWrite',
          actionType: 'other',
          target: 'TodoWrite',
          timestamp: 1_700_000_001_000,
        }),
        10,
      );
      expect(todoRes.sessionBudgetStatus).toBeUndefined();
      expect(repo.getSession(sessionId)?.status).toBe('budget_warned');

      // Move session to budget_exceeded
      db.prepare(
        `UPDATE sessions SET estimated_cost_usd = 10.50, status = 'budget_exceeded' WHERE id = ?`,
      ).run(sessionId);

      // Bookkeeping tool (update_focus) while budget_exceeded
      const focusRes = runPreStep(
        repo,
        makeEvent(sessionId, {
          toolName: 'update_focus',
          actionType: 'other',
          target: 'update_focus',
          timestamp: 1_700_000_002_000,
        }),
        10,
      );
      expect(focusRes.sessionBudgetStatus).toBeUndefined();
      expect(repo.getSession(sessionId)?.status).toBe('budget_exceeded');
    } finally {
      db.close();
    }
  });

  it('auto-heals budget_warned and budget_exceeded to active when limit is raised above warn threshold, and transitions budget_exceeded to budget_warned without duplicate alerts when spend lands between warn and block', () => {
    const { dbPath } = makeTempDb();
    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);

      // Case A: budget_warned -> active when limit raised so spend is < 80% ('ok')
      const s1 = 'sess-heal-warn-to-active';
      runPreStep(repo, makeEvent(s1, { timestamp: 1_700_000_000_000 }), 10);
      db.prepare(`UPDATE sessions SET estimated_cost_usd = 8.50, status = 'budget_warned' WHERE id = ?`).run(
        s1,
      );
      const healWarn = runPreStep(repo, makeEvent(s1, { timestamp: 1_700_000_001_000 }), 20);
      expect(healWarn.sessionBudgetStatus).toBe('ok');
      expect(repo.getSession(s1)?.status).toBe('active');

      // Case B: budget_exceeded -> active when limit raised so spend is < 80% ('ok')
      const s2 = 'sess-heal-exceeded-to-active';
      runPreStep(repo, makeEvent(s2, { timestamp: 1_700_000_000_000 }), 10);
      db.prepare(
        `UPDATE sessions SET estimated_cost_usd = 10.50, status = 'budget_exceeded' WHERE id = ?`,
      ).run(s2);
      const healExceeded = runPreStep(repo, makeEvent(s2, { timestamp: 1_700_000_001_000 }), 25);
      expect(healExceeded.sessionBudgetStatus).toBe('ok');
      expect(repo.getSession(s2)?.status).toBe('active');

      // Case C: budget_exceeded -> budget_warned (no duplicate alert) when limit raised so spend is 87.5% ('warn')
      const s3 = 'sess-heal-exceeded-to-warned';
      runPreStep(repo, makeEvent(s3, { timestamp: 1_700_000_000_000 }), 10);
      db.prepare(
        `UPDATE sessions SET estimated_cost_usd = 10.50, status = 'budget_exceeded' WHERE id = ?`,
      ).run(s3);
      const downgradeToWarn = runPreStep(
        repo,
        makeEvent(s3, { timestamp: 1_700_000_001_000 }),
        12,
      );
      expect(downgradeToWarn.sessionBudgetStatus).toBe('warn');
      expect(downgradeToWarn.alerts.filter((a) => a.type === 'budget_warn')).toHaveLength(0);
      expect(downgradeToWarn.alerts.filter((a) => a.type === 'budget_exceeded')).toHaveLength(0);
      expect(repo.getSession(s3)?.status).toBe('budget_warned');
    } finally {
      db.close();
    }
  });
});

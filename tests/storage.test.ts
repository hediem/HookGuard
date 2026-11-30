import { describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { getDefaultConfig } from '../src/config/defaults.js';
import { estimateEventCost } from '../src/engine/budget.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';
import { computeTargetHash } from '../src/engine/loop-detector.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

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
});

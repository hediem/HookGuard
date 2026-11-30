import { describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { BudgetSchema } from '../src/config/schema.js';
import { estimateEventCost, evaluateBudget } from '../src/engine/budget.js';

const budgetConfig = BudgetSchema.parse({
  session_limit_usd: 1.0,
  warn_at_percent: 80,
  block_at_percent: 100,
  on_exceed: 'block',
});

describe('Budget Tracker', () => {
  it('estimates tokens and cost for pre-tool events', () => {
    const event: NormalizedHookEvent = {
      agent: 'claude-code',
      phase: 'pre',
      sessionId: 'sess-b',
      toolName: 'Bash',
      actionType: 'shell',
      target: 'npm run build',
      cwd: '/repo',
      rawInputChars: 400,
      rawOutputChars: 0,
      isError: false,
      timestamp: Date.now(),
    };

    const est = estimateEventCost(event, budgetConfig);
    expect(est.inputTokens).toBe(1600);
    expect(est.costUsd).toBeGreaterThan(0);
  });

  it('warns once at 80% utilization and blocks at 100%', () => {
    const okRes = evaluateBudget(0.4, 0.01, budgetConfig, false);
    expect(okRes.status).toBe('ok');
    expect(okRes.decision).toBeUndefined();

    const firstWarn = evaluateBudget(0.8, 0.01, budgetConfig, false);
    expect(firstWarn.status).toBe('warn');
    expect(firstWarn.decision).toBe('warn');
    expect(firstWarn.alert?.type).toBe('budget_warn');

    const secondWarn = evaluateBudget(0.85, 0.01, budgetConfig, true);
    expect(secondWarn.status).toBe('warn');
    expect(secondWarn.decision).toBeUndefined();

    const exceeded = evaluateBudget(0.99, 0.02, budgetConfig, true);
    expect(exceeded.status).toBe('exceeded');
    expect(exceeded.decision).toBe('block');
    expect(exceeded.alert?.type).toBe('budget_exceeded');
  });
});

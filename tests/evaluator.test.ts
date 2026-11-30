import { describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { getDefaultConfig } from '../src/config/defaults.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';

function makeEvent(overrides: Partial<NormalizedHookEvent>): NormalizedHookEvent {
  return {
    agent: 'claude-code',
    phase: 'pre',
    sessionId: 'sess-eval',
    toolName: 'Bash',
    actionType: 'shell',
    target: 'rm -rf /',
    cwd: '/repo',
    rawInputChars: 30,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Evaluator', () => {
  it('blocks dangerous commands in enforce mode', () => {
    const config = getDefaultConfig();
    const result = evaluateHookEvent(makeEvent({}), config, {
      recentEvents: [],
      sessionSpentUsd: 0,
      sessionAlreadyWarned: false,
    });

    expect(result.decision).toBe('block');
    expect(result.matchedRuleId).toBe('block-rm-rf');
    expect(result.alerts).toHaveLength(1);
  });

  it('logs alerts without blocking in audit mode', () => {
    const config = { ...getDefaultConfig(), mode: 'audit' as const };
    const result = evaluateHookEvent(makeEvent({}), config, {
      recentEvents: [],
      sessionSpentUsd: 0,
      sessionAlreadyWarned: false,
    });

    expect(result.decision).toBe('allow');
    expect(result.alerts).toHaveLength(1);
    expect(result.alerts[0]?.type).toBe('security_block');
  });
});

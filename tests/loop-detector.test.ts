import { describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { LoopDetectionSchema } from '../src/config/schema.js';
import {
  computeTargetHash,
  evaluateLoopDetection,
  type HistoricalToolEvent,
} from '../src/engine/loop-detector.js';

const defaultLoopConfig = LoopDetectionSchema.parse({});

function makeEvent(overrides: Partial<NormalizedHookEvent>): NormalizedHookEvent {
  return {
    agent: 'antigravity',
    phase: 'pre',
    sessionId: 'sess-loop',
    toolName: 'run_command',
    actionType: 'shell',
    target: 'pnpm test',
    cwd: '/repo',
    rawInputChars: 20,
    rawOutputChars: 0,
    isError: false,
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

describe('Loop & Thrashing Detector', () => {
  it('blocks after N consecutive failed runs of the same command with no file edits', () => {
    const hash = computeTargetHash('shell', 'pnpm test');
    const now = 1_700_000_000_000;
    const history: HistoricalToolEvent[] = [
      { actionType: 'shell', target: 'pnpm test', normalizedHash: hash, isError: true, createdAt: now - 5_000 },
      { actionType: 'shell', target: 'pnpm test', normalizedHash: hash, isError: true, createdAt: now - 10_000 },
      { actionType: 'shell', target: 'pnpm test', normalizedHash: hash, isError: true, createdAt: now - 15_000 },
    ];

    const res = evaluateLoopDetection(makeEvent({ timestamp: now }), history, defaultLoopConfig);
    expect(res.triggered).toBe(true);
    expect(res.decision).toBe('block');
    expect(res.alert?.type).toBe('loop_detected');
    expect(res.alert?.ruleId).toBe('loop-repeated-failures');
  });

  it('resets consecutive failure streak when a file edit occurs in between', () => {
    const cmdHash = computeTargetHash('shell', 'pnpm test');
    const fileHash = computeTargetHash('file_write', 'src/app.ts');
    const now = 1_700_000_000_000;

    // Ordered newest-first: 2 failures, then a file edit, then 2 earlier failures
    const history: HistoricalToolEvent[] = [
      { actionType: 'shell', target: 'pnpm test', normalizedHash: cmdHash, isError: true, createdAt: now - 2_000 },
      { actionType: 'shell', target: 'pnpm test', normalizedHash: cmdHash, isError: true, createdAt: now - 5_000 },
      { actionType: 'file_write', target: 'src/app.ts', normalizedHash: fileHash, isError: false, createdAt: now - 8_000 },
      { actionType: 'shell', target: 'pnpm test', normalizedHash: cmdHash, isError: true, createdAt: now - 12_000 },
      { actionType: 'shell', target: 'pnpm test', normalizedHash: cmdHash, isError: true, createdAt: now - 16_000 },
    ];

    const res = evaluateLoopDetection(makeEvent({ timestamp: now }), history, defaultLoopConfig);
    expect(res.triggered).toBe(false);
  });

  it('warns by default on file thrashing (threshold 10) and supports explicit file_thrash_action: block', () => {
    expect(defaultLoopConfig.file_thrash_threshold).toBe(10);
    expect(defaultLoopConfig.file_thrash_action).toBe('warn');
    expect(defaultLoopConfig.action).toBe('block');

    const fileHash = computeTargetHash('file_write', 'src/broken.ts');
    const now = 1_700_000_000_000;

    // 6 rapid edits are below the default threshold of 10 (no false-positive thrash alert)
    const sixEdits: HistoricalToolEvent[] = Array.from({ length: 6 }, (_, i) => ({
      actionType: 'file_write',
      target: 'src/broken.ts',
      normalizedHash: fileHash,
      isError: false,
      createdAt: now - (i + 1) * 5_000,
    }));
    expect(
      evaluateLoopDetection(
        makeEvent({
          toolName: 'edit_file',
          actionType: 'file_write',
          target: 'src/broken.ts',
          timestamp: now,
        }),
        sixEdits,
        defaultLoopConfig,
      ).triggered,
    ).toBe(false);

    // 10 rapid edits trigger a non-fatal warning by default
    const tenEdits: HistoricalToolEvent[] = Array.from({ length: 10 }, (_, i) => ({
      actionType: 'file_write',
      target: 'src/broken.ts',
      normalizedHash: fileHash,
      isError: false,
      createdAt: now - (i + 1) * 5_000,
    }));

    const res = evaluateLoopDetection(
      makeEvent({
        toolName: 'edit_file',
        actionType: 'file_write',
        target: 'src/broken.ts',
        timestamp: now,
      }),
      tenEdits,
      defaultLoopConfig,
    );

    expect(res.triggered).toBe(true);
    expect(res.decision).toBe('warn');
    expect(res.alert?.type).toBe('file_thrash');
    expect(res.alert?.severity).toBe('warn');

    // Explicit file_thrash_action: 'block' blocks as configured
    const strictThrashConfig = LoopDetectionSchema.parse({ file_thrash_action: 'block' });
    const blockedRes = evaluateLoopDetection(
      makeEvent({
        toolName: 'edit_file',
        actionType: 'file_write',
        target: 'src/broken.ts',
        timestamp: now,
      }),
      tenEdits,
      strictThrashConfig,
    );
    expect(blockedRes.triggered).toBe(true);
    expect(blockedRes.decision).toBe('block');
    expect(blockedRes.alert?.severity).toBe('critical');
  });

  it('blocks consecutive identical shell commands with no file edits even if host omits PostToolUse error', () => {
    const hash = computeTargetHash('shell', 'node -e "process.exit(1)"');
    const now = 1_700_000_000_000;
    const history: HistoricalToolEvent[] = [
      { actionType: 'shell', target: 'node -e "process.exit(1)"', normalizedHash: hash, isError: false, createdAt: now - 5_000 },
      { actionType: 'shell', target: 'node -e "process.exit(1)"', normalizedHash: hash, isError: false, createdAt: now - 10_000 },
      { actionType: 'shell', target: 'node -e "process.exit(1)"', normalizedHash: hash, isError: false, createdAt: now - 15_000 },
    ];

    const res = evaluateLoopDetection(
      makeEvent({ target: 'node -e "process.exit(1)"', timestamp: now }),
      history,
      defaultLoopConfig,
    );
    expect(res.triggered).toBe(true);
    expect(res.decision).toBe('block');
    expect(res.alert?.ruleId).toBe('loop-consecutive-command');
  });
});

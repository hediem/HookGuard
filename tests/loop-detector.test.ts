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

  it('detects file thrashing when the same file is edited repeatedly in a short window', () => {
    const fileHash = computeTargetHash('file_write', 'src/broken.ts');
    const now = 1_700_000_000_000;

    const history: HistoricalToolEvent[] = Array.from({ length: 6 }, (_, i) => ({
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
      history,
      defaultLoopConfig,
    );

    expect(res.triggered).toBe(true);
    expect(res.alert?.type).toBe('file_thrash');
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

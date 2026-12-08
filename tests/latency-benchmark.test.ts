import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { HookGuardConfigSchema } from '../src/config/schema.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';
import { computeTargetHash } from '../src/engine/loop-detector.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-bench-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Hot-Path <50ms Latency Benchmark', () => {
  it('maintains sub-50ms median PreToolUse evaluation + SQLite WAL persistence with all guards enabled', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'bench.db');
    const sampleFile = path.join(dir, 'src', 'service.ts');
    fs.mkdirSync(path.dirname(sampleFile), { recursive: true });
    fs.writeFileSync(sampleFile, 'export const ok = true;\n', 'utf8');

    const config = HookGuardConfigSchema.parse({
      presets: ['recommended', 'autonomous', 'database-safe', 'cloud-safe'],
      concurrency_guard: { enabled: true },
      bloat_detection: { enabled: true },
      secret_dlp: { enabled: true, entropy_detection: true },
      token_misuse: { enabled: true },
      budget: { enabled: true, max_calls_per_session: 500 },
    });

    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const samplesMs: number[] = [];

      for (let i = 0; i < 40; i++) {
        const started = performance.now();
        const event: NormalizedHookEvent = {
          agent: 'claude-code',
          phase: 'pre',
          sessionId: 'bench-sess',
          toolCallId: `call_${i}`,
          toolName: i % 2 === 0 ? 'Write' : 'Bash',
          actionType: i % 2 === 0 ? 'file_write' : 'shell',
          target: i % 2 === 0 ? sampleFile : `pnpm vitest run tests/unit-${i}.test.ts`,
          contentPreview: i % 2 === 0 ? 'export function add(a: number, b: number) { return a + b; }' : undefined,
          cwd: dir,
          rawInputChars: 120,
          rawOutputChars: 0,
          isError: false,
          timestamp: Date.now() + i,
        };

        const session = repo.getSession(event.sessionId);
        const recentEvents = repo.getRecentEvents(event.sessionId, 50);
        const activeInFlight =
          event.actionType === 'shell'
            ? repo.getActiveInFlightCommands(event.timestamp - 600_000, event.sessionId)
            : [];

        const result = evaluateHookEvent(event, config, {
          recentEvents,
          sessionSpentUsd: session?.estimated_cost_usd ?? 0,
          sessionAlreadyWarned: false,
          sessionCallCount: session?.total_calls ?? 0,
          sessionTotalTokens:
            (session?.estimated_input_tokens ?? 0) + (session?.estimated_output_tokens ?? 0),
          activeInFlightCommands: activeInFlight,
        });

        const hash = computeTargetHash(event.actionType, event.target);
        const elapsed = performance.now() - started;
        repo.recordPreToolEvent(event, result, hash, 5.0, Math.max(1, Math.round(elapsed)));
        samplesMs.push(performance.now() - started);
      }

      const sorted = [...samplesMs].sort((a, b) => a - b);
      const medianMs = sorted[Math.floor(sorted.length / 2)] ?? 0;
      expect(medianMs).toBeLessThan(50);
    } finally {
      db.close();
    }
  });
});

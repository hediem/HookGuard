import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { DEFAULT_CONFIG_YAML, getDefaultConfig } from '../src/config/defaults.js';
import { HookGuardConfigSchema } from '../src/config/schema.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';
import { computeTargetHash } from '../src/engine/loop-detector.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

const DIST_DIR = path.resolve(process.cwd(), 'dist');
const CLI_PATH = path.join(DIST_DIR, 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-bench-'));
  tempDirs.push(dir);
  return dir;
}

function collectStaticImportClosure(entryFile: string): Set<string> {
  const visited = new Set<string>();
  const stack = [path.resolve(entryFile)];
  // Match top-level ESM static imports (`import ... from "./chunk.js"` or `import "./chunk.js"`), excluding dynamic `import("...")`
  const staticImportRe = /(?:^|\n)\s*import(?:\s+[\s\S]*?\s+from)?\s+['"](\.[^'"]+)['"]/g;

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current) || !fs.existsSync(current)) continue;
    visited.add(current);

    const code = fs.readFileSync(current, 'utf8');
    let match: RegExpExecArray | null;
    staticImportRe.lastIndex = 0;
    while ((match = staticImportRe.exec(code)) !== null) {
      const target = path.resolve(path.dirname(current), match[1]);
      if (!visited.has(target)) {
        stack.push(target);
      }
    }
  }

  return visited;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Hot-Path Bundle Diet & <50ms Latency Benchmark', () => {
  it('keeps zero-Zod getDefaultConfig() strictly equal to HookGuardConfigSchema.parse({})', () => {
    expect(getDefaultConfig()).toStrictEqual(HookGuardConfigSchema.parse({}));
  });

  it('excludes zod and yaml from static imports on the cached hookguard check/log/advise hot path', () => {
    expect(fs.existsSync(CLI_PATH)).toBe(true);
    const cliCode = fs.readFileSync(CLI_PATH, 'utf8');

    // Extract lazy chunk filenames for hot-path commands (`check`, `log`, `advise`)
    const dynamicImportRe = /import\(\s*['"](\.\/(?:check|log|advise)[^'"]+)['"]\s*\)/g;
    const hotCommandChunks: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = dynamicImportRe.exec(cliCode)) !== null) {
      hotCommandChunks.push(path.resolve(DIST_DIR, m[1]));
    }
    expect(hotCommandChunks.length).toBeGreaterThanOrEqual(3);

    const hotPathFiles = collectStaticImportClosure(CLI_PATH);
    for (const cmdChunk of hotCommandChunks) {
      for (const f of collectStaticImportClosure(cmdChunk)) {
        hotPathFiles.add(f);
      }
    }

    for (const file of hotPathFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(
        content.includes('ZodIssueCode'),
        `Expected hot-path chunk ${path.basename(file)} NOT to bundle zod`,
      ).toBe(false);
      expect(
        content.includes('YAMLParseError'),
        `Expected hot-path chunk ${path.basename(file)} NOT to bundle yaml`,
      ).toBe(false);
    }

    // Confirm yaml-parser lazy chunk DOES exist separately in dist/ for cache-miss validation
    const allDistJs = fs
      .readdirSync(DIST_DIR)
      .filter((name) => name.endsWith('.js'))
      .map((name) => path.join(DIST_DIR, name));
    const hasLazyZodYamlChunk = allDistJs.some((file) => {
      if (hotPathFiles.has(file)) return false;
      const content = fs.readFileSync(file, 'utf8');
      return content.includes('ZodIssueCode') || content.includes('YAMLParseError');
    });
    expect(hasLazyZodYamlChunk).toBe(true);
  });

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
          contentPreview:
            i % 2 === 0 ? 'export function add(a: number, b: number) { return a + b; }' : undefined,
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

  it('tracks real cold-spawn CLI E2E latency across cached hookguard check runs alongside internal latency_ms', () => {
    const dir = makeTempDir();
    const homeDir = path.join(dir, '.hookguard-home');
    const dbPath = path.join(homeDir, 'data.db');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'hookguard.yaml'), DEFAULT_CONFIG_YAML, 'utf8');

    const env = {
      ...process.env,
      HOOKGUARD_HOME: homeDir,
      HOOKGUARD_DB: dbPath,
      HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB: 'off',
    };

    const runCheck = (idx: number) =>
      spawnSync(process.execPath, [CLI_PATH, 'check', '--adapter', 'claude-code'], {
        cwd: dir,
        encoding: 'utf8',
        env,
        input: JSON.stringify({
          session_id: 'cold-spawn-bench',
          hook_event_name: 'PreToolUse',
          cwd: dir,
          tool_name: 'Bash',
          tool_input: { command: `echo bench-${idx}` },
        }),
      });

    // Warm-up run populates SQLite schema + .config-cache.json
    const warmup = runCheck(0);
    expect(warmup.status).toBe(0);
    expect(fs.existsSync(path.join(homeDir, '.config-cache.json'))).toBe(true);

    const coldSpawnWallSamplesMs: number[] = [];
    for (let i = 1; i <= 7; i++) {
      const t0 = performance.now();
      const res = runCheck(i);
      const wallMs = performance.now() - t0;
      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim()) as {
        hookSpecificOutput?: { permissionDecision?: string };
      };
      expect(parsed.hookSpecificOutput?.permissionDecision).toBe('allow');
      coldSpawnWallSamplesMs.push(wallMs);
    }

    const sortedWall = [...coldSpawnWallSamplesMs].sort((a, b) => a - b);
    const medianColdSpawnMs = sortedWall[Math.floor(sortedWall.length / 2)] ?? 0;

    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const events = repo.listToolEvents({ sessionId: 'cold-spawn-bench', limit: 20 });
      expect(events.length).toBe(8);
      const cachedInternalLatencies = events
        .slice(0, 7)
        .map((e) => e.latency_ms)
        .sort((a, b) => a - b);
      const medianInternalMs =
        cachedInternalLatencies[Math.floor(cachedInternalLatencies.length / 2)] ?? 0;

      // Internal child-process evaluation + cold SQLite open remains well under 200ms even under
      // parallel test-runner I/O contention, while full OS Node.js process cold-spawn wall time is tracked honestly.
      expect(medianInternalMs).toBeLessThan(200);
      expect(medianColdSpawnMs).toBeGreaterThan(medianInternalMs);
      expect(medianColdSpawnMs).toBeLessThan(1500);
    } finally {
      db.close();
    }
  }, 20_000);
});

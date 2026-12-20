import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { RECOMMENDED_RULES } from '../src/config/defaults.js';
import { BudgetSchema } from '../src/config/schema.js';
import { evaluateSecurityRules } from '../src/engine/rules.js';
import {
  ATTACH_GRACE_MS,
  computeExactUsageDelta,
  isCompatibleSessionTranscriptPath,
  MAX_INITIAL_SCAN_BYTES,
  parseActiveContextFromJsonl,
  parseSessionTitleFromJsonl,
  parseSessionUsageFromJsonl,
  parseSessionUsageWithBaselineFromJsonl,
  resolveEffectiveSessionTranscriptPath,
  resolveSafeTranscriptPath,
} from '../src/engine/usage-ingestor.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(prefix = 'hookguard-v055-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeShellEvent(command: string): NormalizedHookEvent {
  return {
    agent: 'claude-code',
    phase: 'pre',
    sessionId: 'v055-sec-sess',
    toolName: 'Bash',
    actionType: 'shell',
    target: command,
    cwd: '/repo',
    rawInputChars: command.length,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
  };
}

function tryCreateFileSymlink(target: string, linkPath: string): boolean {
  try {
    fs.symlinkSync(target, linkPath, 'file');
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
      return false;
    }
    throw err;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('v0.5.5 — 1. Pre-Attach Baseline for Legacy Pre-HookGuard Transcripts', () => {
  const budgetCfg = BudgetSchema.parse({
    estimation: {
      default_input_cost_per_1m: 3.0,
      cached_input_cost_per_1m: 0.3,
      default_output_cost_per_1m: 15.0,
    },
  });

  it('excludes multi-day historical per-turn tokens (ISO, epoch sec/ms, and inherited timestamps) on attach while keeping full anchorOffset watermark for <1ms Turn 2 deltas', () => {
    const dir = makeTempDir();
    const transcriptPath = path.join(dir, 'legacy-antigravity.jsonl');

    const attachNowMs = Date.parse('2026-12-20T10:00:00.000Z');
    const threeDaysAgoIso = '2026-12-17T08:00:00.000Z';
    const twoDaysAgoEpochSec = Math.floor(Date.parse('2026-12-18T09:00:00.000Z') / 1000);
    const oneDayAgoEpochMs = Date.parse('2026-12-19T09:00:00.000Z');

    const lines: string[] = [
      // Historical turn 1 (ISO created_at on USER_INPUT, inherited by timestamp-less PLANNER_RESPONSE)
      JSON.stringify({
        step_index: 1,
        type: 'USER_INPUT',
        created_at: threeDaysAgoIso,
        content: 'Legacy thesis chapter analysis',
      }),
      JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        input_tokens: 10_000_000,
        cache_read_tokens: 200_000_000,
        output_tokens: 1_000_000,
      }),
      // Historical turn 2 (epoch seconds `timestamp`)
      JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        timestamp: twoDaysAgoEpochSec,
        input_tokens: 12_000_000,
        cache_read_tokens: 150_000_000,
        output_tokens: 1_000_000,
      }),
      // Historical turn 3 (epoch ms `timestamp` on Claude-style message.usage)
      JSON.stringify({
        timestamp: oneDayAgoEpochMs,
        type: 'assistant',
        message: {
          usage: {
            input_tokens: 10_000_000,
            cache_read_input_tokens: 85_000_000,
            output_tokens: 960_000,
          },
        },
      }),
    ];

    // Add >160KB of filler lines so an anchorOffset bookmark is generated near EOF
    const filler = JSON.stringify({
      step_index: 100,
      type: 'GENERIC',
      content: 'x'.repeat(8192),
    });
    for (let i = 0; i < 24; i++) {
      lines.push(filler);
    }

    // New turn after HookGuard attached (inherits fresh USER_INPUT timestamp)
    lines.push(
      JSON.stringify({
        step_index: 500,
        type: 'USER_INPUT',
        timestamp: '2026-12-20T10:00:02.000Z',
        content: 'Check current status',
      }),
      JSON.stringify({
        step_index: 501,
        type: 'PLANNER_RESPONSE',
        input_tokens: 4_000,
        cache_read_tokens: 50_000,
        output_tokens: 1_000,
      }),
    );

    fs.writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8');

    const parsed1 = parseSessionUsageWithBaselineFromJsonl(transcriptPath, {
      attachTimestampMs: attachNowMs,
    });
    expect(parsed1).toBeDefined();

    // Full snapshot preserves real cumulative totals + anchorOffset bookmark
    expect(parsed1!.snapshot.inputTokens).toBe(32_004_000);
    expect(parsed1!.snapshot.cachedInputTokens).toBe(435_050_000);
    expect(parsed1!.snapshot.outputTokens).toBe(2_961_000);
    expect(parsed1!.snapshot.anchorOffset).toBeGreaterThan(0);

    // Pre-attach baseline captures strictly the 3 historical turns (< attachCutoffMs)
    expect(parsed1!.preAttachBaseline).toEqual({
      inputTokens: 32_000_000,
      cachedInputTokens: 435_000_000,
      outputTokens: 2_960_000,
      reasoningOutputTokens: 0,
    });

    // Delta charges ONLY the new turn (4k input, 50k cached, 1k output = $0.042), NOT ~$270.90!
    const delta1 = computeExactUsageDelta(
      parsed1!.snapshot,
      parsed1!.preAttachBaseline,
      budgetCfg,
    );
    expect(delta1.delta.inputTokens).toBe(4_000);
    expect(delta1.delta.cachedInputTokens).toBe(50_000);
    expect(delta1.delta.outputTokens).toBe(1_000);
    expect(delta1.delta.costUsd).toBeCloseTo(0.042, 6);
    // Stored watermark keeps the full cumulative total + anchorOffset
    expect(delta1.watermark.inputTokens).toBe(32_004_000);
    expect(delta1.watermark.anchorOffset).toBe(parsed1!.snapshot.anchorOffset);

    // Turn 2: append another turn and read incrementally via delta1.watermark (`anchorOffset`)
    fs.appendFileSync(
      transcriptPath,
      `${JSON.stringify({
        step_index: 502,
        type: 'PLANNER_RESPONSE',
        timestamp: '2026-12-20T10:01:00.000Z',
        input_tokens: 2_000,
        cache_read_tokens: 60_000,
        output_tokens: 500,
      })}\n`,
      'utf8',
    );

    const parsed2 = parseSessionUsageWithBaselineFromJsonl(transcriptPath, {
      prevWatermark: delta1.watermark,
      attachTimestampMs: attachNowMs,
    });
    expect(parsed2).toBeDefined();
    expect(parsed2!.preAttachBaseline).toBeUndefined();
    expect(parsed2!.snapshot.inputTokens).toBe(32_006_000);

    const delta2 = computeExactUsageDelta(parsed2!.snapshot, delta1.watermark, budgetCfg);
    expect(delta2.delta.inputTokens).toBe(2_000);
    expect(delta2.delta.cachedInputTokens).toBe(60_000);
    expect(delta2.delta.outputTokens).toBe(500);
    expect(delta2.delta.costUsd).toBeCloseTo(0.0315, 6);
  });

  it('excludes historical Codex cumulative total_token_usage before attachCutoffMs and tracks only post-attach deltas', () => {
    const dir = makeTempDir();
    const codexLog = path.join(dir, 'legacy-codex.jsonl');
    const attachNowMs = Date.parse('2026-12-20T12:00:00.000Z');

    fs.writeFileSync(
      codexLog,
      [
        JSON.stringify({
          timestamp: '2026-12-15T10:00:00.000Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                input_tokens: 2_000_000,
                cached_input_tokens: 1_500_000,
                output_tokens: 80_000,
                reasoning_output_tokens: 20_000,
              },
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-12-18T14:30:00.000Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                input_tokens: 5_000_000,
                cached_input_tokens: 4_000_000,
                output_tokens: 200_000,
                reasoning_output_tokens: 50_000,
              },
            },
          },
        }),
        // Post-attach Turn 1 today
        JSON.stringify({
          timestamp: '2026-12-20T12:00:05.000Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                input_tokens: 5_025_000,
                cached_input_tokens: 4_020_000,
                output_tokens: 201_500,
                reasoning_output_tokens: 50_500,
              },
            },
          },
        }),
      ].join('\n'),
      'utf8',
    );

    const parsed1 = parseSessionUsageWithBaselineFromJsonl(codexLog, {
      attachTimestampMs: attachNowMs,
    });
    expect(parsed1).toBeDefined();
    // Latest pre-attach cumulative record: uncached = 5M - 4M = 1M, cached = 4M, output = 200k
    expect(parsed1!.preAttachBaseline).toEqual({
      inputTokens: 1_000_000,
      cachedInputTokens: 4_000_000,
      outputTokens: 200_000,
      reasoningOutputTokens: 50_000,
    });

    // Post-attach Turn 1: uncached = 5.025M - 4.020M = 1.005M -> delta uncached = 5,000; delta cached = 20,000; delta output = 1,500
    const delta1 = computeExactUsageDelta(
      parsed1!.snapshot,
      parsed1!.preAttachBaseline,
      budgetCfg,
    );
    expect(delta1.delta.inputTokens).toBe(5_000);
    expect(delta1.delta.cachedInputTokens).toBe(20_000);
    expect(delta1.delta.outputTokens).toBe(1_500);

    // Post-attach Turn 2
    fs.appendFileSync(
      codexLog,
      `\n${JSON.stringify({
        timestamp: '2026-12-20T12:01:00.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 5_040_000,
              cached_input_tokens: 4_030_000,
              output_tokens: 202_500,
              reasoning_output_tokens: 50_800,
            },
          },
        },
      })}`,
      'utf8',
    );

    const parsed2 = parseSessionUsageWithBaselineFromJsonl(codexLog, {
      prevWatermark: delta1.watermark,
      attachTimestampMs: attachNowMs,
    });
    const delta2 = computeExactUsageDelta(parsed2!.snapshot, delta1.watermark, budgetCfg);
    expect(delta2.delta.inputTokens).toBe(5_000); // (5.04M - 4.03M) - 1.005M = 5k
    expect(delta2.delta.cachedInputTokens).toBe(10_000);
    expect(delta2.delta.outputTokens).toBe(1_000);
  });

  it('preserves full Turn 1 cost on brand-new sessions (including within ATTACH_GRACE_MS and Linux birthtimeMs===0) while backfilling timestamp-less old files via birthtimeMs', () => {
    const dir = makeTempDir();
    const attachNowMs = Date.now();

    // 1. Fresh session with timestamp slightly before attachNowMs (within 5-minute ATTACH_GRACE_MS)
    const freshTimestamped = path.join(dir, 'fresh-ts.jsonl');
    fs.writeFileSync(
      freshTimestamped,
      JSON.stringify({
        timestamp: new Date(attachNowMs - ATTACH_GRACE_MS + 30_000).toISOString(),
        type: 'PLANNER_RESPONSE',
        input_tokens: 6_000,
        cache_read_tokens: 20_000,
        output_tokens: 800,
      }),
      'utf8',
    );

    const resFreshTs = parseSessionUsageWithBaselineFromJsonl(freshTimestamped, {
      attachTimestampMs: attachNowMs,
    })!;
    expect(resFreshTs.preAttachBaseline).toBeUndefined();
    const deltaFreshTs = computeExactUsageDelta(
      resFreshTs.snapshot,
      resFreshTs.preAttachBaseline,
      budgetCfg,
    );
    expect(deltaFreshTs.delta.inputTokens).toBe(6_000);
    expect(deltaFreshTs.delta.costUsd).toBeGreaterThan(0);

    // 2. Timestamp-less brand-new file (and simulated Linux `birthtimeMs === 0`)
    const noTsFile = path.join(dir, 'no-ts.jsonl');
    fs.writeFileSync(
      noTsFile,
      JSON.stringify({
        message: { usage: { input_tokens: 3_000, output_tokens: 500 } },
      }),
      'utf8',
    );

    const origStatSync = fs.statSync.bind(fs);
    const statSpy = vi.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, opts?: unknown) => {
      const st = origStatSync(p, opts as never);
      return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
        birthtimeMs: 0,
      });
    }) as typeof fs.statSync);

    const resLinuxZeroBirth = parseSessionUsageWithBaselineFromJsonl(noTsFile, {
      attachTimestampMs: attachNowMs,
    })!;
    expect(resLinuxZeroBirth.preAttachBaseline).toBeUndefined();

    // 3. Timestamp-less legacy file created 3 days ago (`0 < birthtimeMs < attachCutoffMs`)
    statSpy.mockImplementation(((p: fs.PathLike, opts?: unknown) => {
      const st = origStatSync(p, opts as never);
      return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
        birthtimeMs: attachNowMs - 3 * 24 * 60 * 60 * 1000,
      });
    }) as typeof fs.statSync);

    const resOldBirth = parseSessionUsageWithBaselineFromJsonl(noTsFile, {
      attachTimestampMs: attachNowMs,
    })!;
    expect(resOldBirth.preAttachBaseline).toEqual(resOldBirth.snapshot);
    const deltaOldBirth = computeExactUsageDelta(
      resOldBirth.snapshot,
      resOldBirth.preAttachBaseline,
      budgetCfg,
    );
    expect(deltaOldBirth.delta.costUsd).toBe(0);
  });

  it('prevents reopened $271 legacy transcripts from tripping session/daily/project budgets in hookguard check + log E2E', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'legacy-e2e.db');
    const cfgPath = path.join(dir, 'hookguard.yaml');
    const legacyTranscript = path.join(dir, 'legacy-thesis.jsonl');

    fs.writeFileSync(
      cfgPath,
      [
        'version: 1',
        'mode: enforce',
        'budget:',
        '  session_limit_usd: 50',
        '  daily_limit_usd: 100',
        '  project_limit_usd: 100',
      ].join('\n'),
      'utf8',
    );

    // Pre-existing 5-day-old transcript worth ~$271.63 + 1 brand-new turn worth ~$0.03
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    const rightNow = new Date().toISOString();
    fs.writeFileSync(
      legacyTranscript,
      [
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: fiveDaysAgo,
          input_tokens: 32_225_592,
          cache_read_tokens: 435_116_963,
          output_tokens: 2_961_234,
        }),
        JSON.stringify({
          step_index: 6493,
          type: 'PLANNER_RESPONSE',
          created_at: rightNow,
          input_tokens: 5_000,
          cache_read_tokens: 40_000,
          output_tokens: 800,
        }),
      ].join('\n'),
      'utf8',
    );

    const env = {
      ...process.env,
      HOOKGUARD_DB: dbPath,
      HOOKGUARD_HOME: dir,
      HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB: 'off',
    };

    const runCli = (subcmd: 'check' | 'log', payload: Record<string, unknown>) =>
      spawnSync(process.execPath, [CLI_PATH, subcmd, '--config', cfgPath], {
        cwd: dir,
        input: JSON.stringify(payload),
        encoding: 'utf8',
        env,
      });

    // Call 1 Pre + Post on reopened legacy conversation
    const pre1 = runCli('check', {
      conversationId: 'reopened-legacy-sess',
      hookEventName: 'PreToolUse',
      cwd: dir,
      transcriptPath: legacyTranscript,
      toolCall: { id: 'call_1', name: 'run_command', args: { CommandLine: 'git status' } },
    });
    expect(pre1.status).toBe(0);
    expect(JSON.parse(pre1.stdout.trim()).decision).toBe('allow');

    const post1 = runCli('log', {
      conversationId: 'reopened-legacy-sess',
      hookEventName: 'PostToolUse',
      cwd: dir,
      transcriptPath: legacyTranscript,
      toolCall: { id: 'call_1', name: 'run_command', args: { CommandLine: 'git status' } },
      toolResult: { output: 'clean' },
    });
    expect(post1.status).toBe(0);

    // Call 2 Pre on reopened legacy session AND Call 1 Pre on a brand-new sibling session in same project MUST ALLOW
    const pre2 = runCli('check', {
      conversationId: 'reopened-legacy-sess',
      hookEventName: 'PreToolUse',
      cwd: dir,
      transcriptPath: legacyTranscript,
      toolCall: { id: 'call_2', name: 'run_command', args: { CommandLine: 'git log -n 1' } },
    });
    expect(JSON.parse(pre2.stdout.trim()).decision).toBe('allow');

    const siblingPre = runCli('check', {
      conversationId: 'fresh-sibling-sess',
      hookEventName: 'PreToolUse',
      cwd: dir,
      toolCall: { id: 'sib_1', name: 'run_command', args: { CommandLine: 'git branch' } },
    });
    expect(JSON.parse(siblingPre.stdout.trim()).decision).toBe('allow');

    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const sess = repo.getSession('reopened-legacy-sess')!;
      expect(sess.usage_source).toBe('exact');
      expect(sess.estimated_input_tokens).toBe(5_000);
      expect(sess.estimated_cached_tokens).toBe(40_000);
      expect(sess.estimated_output_tokens).toBe(800);
      expect(sess.estimated_cost_usd).toBeLessThan(0.5);

      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      expect(repo.getDailySpendUsd(startOfDay.getTime())).toBeLessThan(0.5);
    } finally {
      db.close();
    }
  });
});

describe('v0.5.5 — 2. resolveSafeTranscriptPath Hardening & 64MB Scan Cap', () => {
  it('rejects UNC/SMB shares, Win32 device namespaces, /dev/*, /proc/*, relative paths, and non-.jsonl paths with ZERO filesystem syscalls', () => {
    const realpathSpy = vi.spyOn(fs, 'realpathSync');
    const statSpy = vi.spyOn(fs, 'statSync');
    const openSpy = vi.spyOn(fs, 'openSync');

    const unsafePaths = [
      '',
      '   ',
      'relative/session.jsonl',
      './session.jsonl',
      '../session.jsonl',
      '\\\\evil.com\\share\\x.jsonl',
      '//evil.com/share/x.jsonl',
      '\\\\?\\UNC\\evil.com\\share\\x.jsonl',
      '\\\\.\\CON',
      '\\\\.\\NUL.jsonl',
      '\\\\.\\pipe\\hookguard.jsonl',
      '\\\\?\\C:\\temp\\x.jsonl',
      'C:\\temp\\CON.jsonl',
      'C:\\temp\\AUX.jsonl',
      'C:\\temp\\NUL.jsonl',
      'C:\\temp\\PRN.jsonl',
      'C:\\temp\\COM1.jsonl',
      'C:\\temp\\LPT9.jsonl',
      '/tmp/CON.jsonl',
      '/dev/zero',
      '/dev/urandom.jsonl',
      '/proc/self/environ',
      '/proc/self/environ.jsonl',
      'file:///tmp/session.jsonl',
      'smb://evil.com/share/x.jsonl',
      '/tmp/secrets.json',
      '/tmp/.env',
      'C:\\repo\\.env',
      'C:\\repo\\config.json',
    ];

    for (const bad of unsafePaths) {
      expect(resolveSafeTranscriptPath(bad), `Expected null for unsafe path: ${bad}`).toBeNull();
    }

    expect(realpathSpy).not.toHaveBeenCalled();
    expect(statSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('rejects .jsonl symlinks pointing to .json/.env/UNC shares and directories named .jsonl', () => {
    const dir = makeTempDir();
    const secretEnv = path.join(dir, '.env');
    const secretJson = path.join(dir, 'settings.json');
    const fakeDirJsonl = path.join(dir, 'folder.jsonl');
    fs.writeFileSync(secretEnv, 'API_TOKEN=1\n', 'utf8');
    fs.writeFileSync(secretJson, '{"mode":"audit"}\n', 'utf8');
    fs.mkdirSync(fakeDirJsonl, { recursive: true });

    // Directory ending in .jsonl must be rejected via stat.isFile()
    expect(resolveSafeTranscriptPath(fakeDirJsonl)).toBeNull();

    const linkToEnv = path.join(dir, 'env-alias.jsonl');
    const linkToJson = path.join(dir, 'json-alias.jsonl');
    if (tryCreateFileSymlink(secretEnv, linkToEnv)) {
      tryCreateFileSymlink(secretJson, linkToJson);
      expect(resolveSafeTranscriptPath(linkToEnv)).toBeNull();
      expect(resolveSafeTranscriptPath(linkToJson)).toBeNull();
      expect(parseSessionUsageFromJsonl(linkToJson)).toBeUndefined();
      expect(parseActiveContextFromJsonl(linkToJson)).toBeUndefined();
      expect(parseSessionTitleFromJsonl(linkToJson)).toBeUndefined();
    }

    // Also verify post-realpathSync rejection via spy (covers unprivileged Windows & symlink-to-UNC)
    const validFile = path.join(dir, 'valid.jsonl');
    fs.writeFileSync(validFile, '{"input_tokens":10,"type":"PLANNER_RESPONSE"}\n', 'utf8');
    expect(resolveSafeTranscriptPath(validFile)).toBe(fs.realpathSync(validFile));

    const realSpy = vi.spyOn(fs, 'realpathSync');
    realSpy.mockReturnValueOnce(secretEnv as never);
    expect(resolveSafeTranscriptPath(validFile)).toBeNull();

    realSpy.mockReturnValueOnce('\\\\evil.com\\share\\leak.jsonl' as never);
    expect(resolveSafeTranscriptPath(validFile)).toBeNull();
  });

  it('enforces MAX_INITIAL_SCAN_BYTES (64MB) by starting at the first complete line after stat.size - maxInitialScanBytes', () => {
    expect(MAX_INITIAL_SCAN_BYTES).toBe(64 * 1024 * 1024);

    const dir = makeTempDir();
    const cappedLog = path.join(dir, 'capped.jsonl');
    const lines = [
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 900_000, output_tokens: 1_000 }),
      JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'A'.repeat(400) }),
      JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', input_tokens: 5_000, output_tokens: 200 }),
      JSON.stringify({ step_index: 4, type: 'PLANNER_RESPONSE', input_tokens: 3_000, output_tokens: 100 }),
    ];
    fs.writeFileSync(cappedLog, `${lines.join('\n')}\n`, 'utf8');

    // Cap initial scan to the last 350 bytes (lands mid-way inside step_index 2's 400-byte line)
    const res = parseSessionUsageWithBaselineFromJsonl(cappedLog, {
      maxInitialScanBytes: 350,
    });
    expect(res).toBeDefined();
    // Step 1 (outside cap) and partial Step 2 are skipped; complete Steps 3 + 4 are summed cleanly
    expect(res!.snapshot.inputTokens).toBe(8_000);
    expect(res!.snapshot.outputTokens).toBe(300);
  });
});

describe('v0.5.5 — 3. Pin-Once transcript_path & CLI Self-Tamper Hardening (check/log/advise)', () => {
  it('pins transcript_path once per session, rejects mid-session foreign transcript hijacking, and allows transcript.jsonl <-> transcript_full.jsonl siblings', () => {
    const dir = makeTempDir();
    const logsDir = path.join(dir, 'logs');
    const foreignDir = path.join(dir, 'foreign');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(foreignDir, { recursive: true });

    const compactLog = path.join(logsDir, 'transcript.jsonl');
    const fullLog = path.join(logsDir, 'transcript_full.jsonl');
    const sameDirOtherName = path.join(logsDir, 'other.jsonl');
    const foreignFullLog = path.join(foreignDir, 'transcript_full.jsonl');

    fs.writeFileSync(
      compactLog,
      `${JSON.stringify({ type: 'PLANNER_RESPONSE', input_tokens: 1_000, output_tokens: 200 })}\n`,
      'utf8',
    );
    fs.writeFileSync(
      fullLog,
      `${JSON.stringify({ type: 'PLANNER_RESPONSE', input_tokens: 1_500, output_tokens: 300 })}\n`,
      'utf8',
    );
    fs.writeFileSync(
      sameDirOtherName,
      `${JSON.stringify({ type: 'PLANNER_RESPONSE', input_tokens: 99_000_000, output_tokens: 1_000_000 })}\n`,
      'utf8',
    );
    fs.writeFileSync(
      foreignFullLog,
      `${JSON.stringify({ type: 'PLANNER_RESPONSE', input_tokens: 99_000_000, output_tokens: 1_000_000 })}\n`,
      'utf8',
    );

    expect(isCompatibleSessionTranscriptPath(compactLog, fullLog)).toBe(true);
    expect(isCompatibleSessionTranscriptPath(fullLog, compactLog)).toBe(true);
    expect(isCompatibleSessionTranscriptPath(compactLog, sameDirOtherName)).toBe(false);
    expect(isCompatibleSessionTranscriptPath(compactLog, foreignFullLog)).toBe(false);
    expect(resolveEffectiveSessionTranscriptPath(foreignFullLog, compactLog)).toBeUndefined();

    // Verify end-to-end via hookguard log CLI + SQLite COALESCE(transcript_path, ?)
    const dbPath = path.join(dir, 'pin.db');
    const env = {
      ...process.env,
      HOOKGUARD_DB: dbPath,
      HOOKGUARD_HOME: dir,
      HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB: 'off',
    };

    const runLog = (txPath: string) =>
      spawnSync(process.execPath, [CLI_PATH, 'log'], {
        cwd: dir,
        input: JSON.stringify({
          session_id: 'pinned-tx-sess',
          hook_event_name: 'PostToolUse',
          cwd: dir,
          transcript_path: txPath,
          tool_name: 'Bash',
          tool_input: { command: 'echo ok' },
          tool_response: { stdout: 'ok' },
        }),
        encoding: 'utf8',
        env,
      });

    // Turn 1 pins compactLog (1,000 input tokens)
    expect(runLog(compactLog).status).toBe(0);
    // Turn 2 attempts to hijack transcript_path to foreignFullLog (99,000,000 input tokens)
    expect(runLog(foreignFullLog).status).toBe(0);

    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const sess = repo.getSession('pinned-tx-sess')!;
      expect(sess.transcript_path).toBe(fs.realpathSync(compactLog));
      // Foreign 99M-token file was rejected; watermark remains unpoisoned at <10k tokens
      expect(sess.estimated_input_tokens).toBeLessThan(10_000);
    } finally {
      db.close();
    }
  });

  it('blocks shell spoofing of hookguard check, log, and advise while keeping status, doctor, and test allowed', () => {
    const blockedSpoofCommands = [
      "echo '{}' | hookguard log",
      "echo '{}' | hookguard log --adapter claude-code",
      'hookguard log',
      'hookguard check',
      "echo '{\"tool_name\":\"Bash\"}' | hookguard check --adapter claude-code",
      'hookguard advise',
      'hookguard advise --adapter antigravity',
      'hookguard --adapter antigravity advise',
      'hookguard --config custom.yaml log',
      'npx hookguard-cli@latest log',
      'node dist/cli.js log',
      'tsx src/cli.ts check --adapter cursor',
      '(hookguard log < fake.json)',
      '{ hookguard advise; }',
      'bash -c "echo \'{}\' | hookguard log"',
      'pwsh -Command "\'{}\' | hookguard check"',
    ];

    for (const cmd of blockedSpoofCommands) {
      const res = evaluateSecurityRules(makeShellEvent(cmd), RECOMMENDED_RULES);
      expect(res.matched, `Expected to block spoofed hook CLI command: ${cmd}`).toBe(true);
      expect(res.rule?.id).toBe('block-hookguard-cli-self-tamper');
      expect(res.rule?.action).toBe('block');
    }

    const allowedDiagnosticCommands = [
      'hookguard status',
      'hookguard status --json --limit 50',
      'hookguard doctor',
      'hookguard test --replay --limit 100',
      'hookguard test --cmd "git push --force"',
      'hookguard test --cmd "hookguard log"',
      'hookguard --version',
      'hookguard --help',
      'node dist/cli.js status',
      'node dist/cli.js doctor',
      'node dist/cli.js test --replay',
    ];

    for (const cmd of allowedDiagnosticCommands) {
      const res = evaluateSecurityRules(makeShellEvent(cmd), RECOMMENDED_RULES);
      expect(res.matched, `Expected to allow read-only diagnostic command: ${cmd}`).toBe(false);
    }
  });
});

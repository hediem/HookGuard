import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BudgetSchema } from '../src/config/schema.js';
import {
  computeExactUsageDelta,
  parseSessionTitleFromJsonl,
  parseSessionUsageFromJsonl,
} from '../src/engine/usage-ingestor.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-usage-'));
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

describe('Exact Token Usage Ingestion', () => {
  it('parses Claude Code per-turn JSONL usage and computes exact USD cost', () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, 'claude-transcript.jsonl');
    fs.writeFileSync(
      logPath,
      [
        JSON.stringify({
          type: 'assistant',
          message: {
            usage: {
              input_tokens: 1000,
              cache_read_input_tokens: 20000,
              output_tokens: 500,
            },
          },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            usage: {
              input_tokens: 2000,
              cache_read_input_tokens: 30000,
              output_tokens: 1500,
            },
          },
        }),
      ].join('\n'),
      'utf8',
    );

    const snap = parseSessionUsageFromJsonl(logPath);
    expect(snap).toEqual({
      inputTokens: 3000,
      cachedInputTokens: 50000,
      outputTokens: 2000,
      reasoningOutputTokens: 0,
    });

    const cfg = BudgetSchema.parse({
      estimation: {
        default_input_cost_per_1m: 3.0,
        cached_input_cost_per_1m: 0.3,
        default_output_cost_per_1m: 15.0,
      },
    });
    const res = computeExactUsageDelta(snap!, undefined, cfg);
    // 3000*3/1e6 (0.009) + 50000*0.3/1e6 (0.015) + 2000*15/1e6 (0.030) = 0.054
    expect(res.delta.costUsd).toBeCloseTo(0.054, 6);
  });

  it('tracks Codex cumulative counters with watermark deltas so resumed sessions never double-count', () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, 'codex-rollout.jsonl');
    fs.writeFileSync(
      logPath,
      [
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                input_tokens: 100000,
                cached_input_tokens: 80000,
                output_tokens: 2000,
                reasoning_output_tokens: 1000,
              },
            },
          },
        }),
      ].join('\n'),
      'utf8',
    );

    const cfg = BudgetSchema.parse({});
    const snap1 = parseSessionUsageFromJsonl(logPath)!;
    expect(snap1.inputTokens).toBe(20000); // uncached = 100k - 80k
    expect(snap1.cachedInputTokens).toBe(80000);

    const delta1 = computeExactUsageDelta(snap1, undefined, cfg);
    expect(delta1.delta.inputTokens).toBe(20000);

    // Re-ingesting the same cumulative snapshot yields 0 delta (no double-counting!)
    const repeat = computeExactUsageDelta(snap1, delta1.watermark, cfg);
    expect(repeat.delta.inputTokens).toBe(0);
    expect(repeat.delta.cachedInputTokens).toBe(0);
    expect(repeat.delta.outputTokens).toBe(0);
    expect(repeat.delta.costUsd).toBe(0);

    // Appending a newer cumulative snapshot yields only the incremental delta
    fs.appendFileSync(
      logPath,
      `\n${JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 150000,
              cached_input_tokens: 120000,
              output_tokens: 3500,
              reasoning_output_tokens: 1500,
            },
          },
        },
      })}`,
      'utf8',
    );

    const snap2 = parseSessionUsageFromJsonl(logPath)!;
    const delta2 = computeExactUsageDelta(snap2, delta1.watermark, cfg);
    expect(delta2.delta.inputTokens).toBe(10000); // 30k - 20k
    expect(delta2.delta.cachedInputTokens).toBe(40000); // 120k - 80k
    expect(delta2.delta.outputTokens).toBe(1500); // 3.5k - 2k
  });

  it('ingests exact usage in hookguard log CLI E2E and falls back cleanly when transcript is missing', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');
    const transcriptPath = path.join(dir, 'session.jsonl');

    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({
        message: { usage: { input_tokens: 5000, cache_read_input_tokens: 40000, output_tokens: 1000 } },
      }),
      'utf8',
    );

    const runLog = (payload: Record<string, unknown>) =>
      spawnSync(process.execPath, [CLI_PATH, 'log'], {
        cwd: dir,
        input: JSON.stringify(payload),
        encoding: 'utf8',
        env: { ...process.env, HOOKGUARD_DB: dbPath },
      });

    const r1 = runLog({
      session_id: 'exact-cli-sess',
      hook_event_name: 'PostToolUse',
      cwd: dir,
      transcript_path: transcriptPath,
      tool_name: 'Bash',
      tool_input: { command: 'pnpm test' },
      tool_response: { stdout: 'ok' },
    });
    expect(r1.status).toBe(0);

    // Second call with unchanged transcript must NOT double-count
    const r2 = runLog({
      session_id: 'exact-cli-sess',
      hook_event_name: 'PostToolUse',
      cwd: dir,
      transcript_path: transcriptPath,
      tool_name: 'Bash',
      tool_input: { command: 'pnpm test' },
      tool_response: { stdout: 'ok' },
    });
    expect(r2.status).toBe(0);

    // Missing transcript falls back smoothly to estimation
    const r3 = runLog({
      session_id: 'fallback-cli-sess',
      hook_event_name: 'PostToolUse',
      cwd: dir,
      transcript_path: path.join(dir, 'nonexistent.jsonl'),
      tool_name: 'Bash',
      tool_input: { command: 'echo hi' },
      tool_response: { stdout: 'hi' },
    });
    expect(r3.status).toBe(0);

    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const exactSess = repo.getSession('exact-cli-sess');
      expect(exactSess?.usage_source).toBe('exact');
      expect(exactSess?.estimated_input_tokens).toBe(5000);
      expect(exactSess?.estimated_cached_tokens).toBe(40000);
      expect(exactSess?.estimated_output_tokens).toBe(1000);

      const fallbackSess = repo.getSession('fallback-cli-sess');
      expect(fallbackSess?.usage_source).toBe('estimated');
    } finally {
      db.close();
    }
  });

  it('extracts session title from Claude Code and Codex JSONL transcripts and backfills sessions.title on hookguard log', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');
    const claudeLog = path.join(dir, 'claude-title.jsonl');
    const codexLog = path.join(dir, 'codex-title.jsonl');

    fs.writeFileSync(
      claudeLog,
      [
        JSON.stringify({
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Fix SSE config reload and session title display' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          message: { usage: { input_tokens: 1200, output_tokens: 300 } },
        }),
      ].join('\n'),
      'utf8',
    );

    fs.writeFileSync(
      codexLog,
      [
        JSON.stringify({
          type: 'response_item',
          payload: {
            role: 'user',
            content: [
              { type: 'input_text', text: '<environment_context>cwd: /repo</environment_context>' },
              { type: 'input_text', text: 'Audit SQLite migrations for sessions.title column' },
            ],
          },
        }),
      ].join('\n'),
      'utf8',
    );

    expect(parseSessionTitleFromJsonl(claudeLog)).toBe(
      'Fix SSE config reload and session title display',
    );
    expect(parseSessionTitleFromJsonl(codexLog)).toBe(
      'Audit SQLite migrations for sessions.title column',
    );

    const r = spawnSync(process.execPath, [CLI_PATH, 'log'], {
      cwd: dir,
      input: JSON.stringify({
        session_id: 'claude-jsonl-title-sess',
        hook_event_name: 'PostToolUse',
        cwd: dir,
        transcript_path: claudeLog,
        tool_name: 'Bash',
        tool_input: { command: 'pnpm test' },
        tool_response: { stdout: 'ok' },
      }),
      encoding: 'utf8',
      env: { ...process.env, HOOKGUARD_DB: dbPath },
    });
    expect(r.status).toBe(0);

    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const sess = repo.getSession('claude-jsonl-title-sess');
      expect(sess?.title).toBe('Fix SSE config reload and session title display');
    } finally {
      db.close();
    }
  });
});

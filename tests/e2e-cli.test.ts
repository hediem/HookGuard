import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempEnv(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-e2e-'));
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

function runCli(args: string[], dbPath: string, stdinJson?: Record<string, unknown>) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    input: stdinJson ? JSON.stringify(stdinJson) : undefined,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOOKGUARD_DB: dbPath,
    },
  });
}

describe('CLI E2E', () => {
  it('blocks rm -rf for Claude Code and records stats via status --json', () => {
    const { dbPath } = makeTempEnv();

    const res = runCli(['check'], dbPath, {
      session_id: 'e2e-claude-1',
      hook_event_name: 'PreToolUse',
      cwd: process.cwd(),
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf ./src' },
      tool_use_id: 'toolu_e2e_1',
    });

    expect(res.status).toBe(0);
    const out = JSON.parse(res.stdout.trim());
    expect(out.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain('[HookGuard]');

    const statusRes = runCli(['status', '--json'], dbPath);
    expect(statusRes.status).toBe(0);
    const status = JSON.parse(statusRes.stdout.trim());
    expect(status.overview.totalCalls).toBe(1);
    expect(status.overview.blockedCalls).toBe(1);
    const maxColdLatencyMs = process.env.CI ? 500 : 250;
    expect(Number.isFinite(status.overview.avgLatencyMs)).toBe(true);
    expect(status.overview.avgLatencyMs).toBeGreaterThanOrEqual(0);
    expect(status.overview.avgLatencyMs).toBeLessThan(maxColdLatencyMs);
  });

  it('detects repeated failing command loop across check + log invocations for Antigravity', () => {
    const { dbPath } = makeTempEnv();

    for (let i = 0; i < 3; i++) {
      const pre = runCli(['check'], dbPath, {
        conversationId: 'e2e-agy-1',
        hookEventName: 'PreToolUse',
        cwd: process.cwd(),
        toolCall: {
          id: `call_${i}`,
          name: 'run_command',
          args: { CommandLine: 'npm test' },
        },
      });
      expect(pre.status).toBe(0);
      expect(JSON.parse(pre.stdout.trim()).decision).toBe('allow');

      const post = runCli(['log'], dbPath, {
        conversationId: 'e2e-agy-1',
        hookEventName: 'PostToolUse',
        cwd: process.cwd(),
        toolCall: {
          id: `call_${i}`,
          name: 'run_command',
          args: { CommandLine: 'npm test' },
        },
        error: 'exit status 1',
      });
      expect(post.status).toBe(0);
    }

    const fourth = runCli(['check'], dbPath, {
      conversationId: 'e2e-agy-1',
      hookEventName: 'PreToolUse',
      cwd: process.cwd(),
      toolCall: {
        id: 'call_3',
        name: 'run_command',
        args: { CommandLine: 'npm test' },
      },
    });
    expect(fourth.status).toBe(0);
    const fourthOut = JSON.parse(fourth.stdout.trim());
    expect(fourthOut.decision).toBe('deny');
    expect(fourthOut.reason).toContain('Loop detected');
  });
});

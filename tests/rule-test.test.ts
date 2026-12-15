import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { replayStoredEvents, testSingleTarget } from '../src/commands/test.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-ruletest-'));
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

describe('hookguard test (--cmd, --file, --replay)', () => {
  it('evaluates shell commands and file read/write targets with canonical realpath', async () => {
    const dir = makeTempDir();
    const secretDir = path.join(dir, 'secrets');
    fs.mkdirSync(secretDir, { recursive: true });
    fs.writeFileSync(path.join(secretDir, '.env'), 'SECRET=1\n', 'utf8');

    const linkDir = path.join(dir, 'alias');
    fs.symlinkSync(secretDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');

    const cmdRes = await testSingleTarget({ cmd: 'cat .en*', cwd: dir });
    expect(cmdRes.decision).toBe('block');
    expect(cmdRes.matchedRuleId).toBe('block-obfuscated-secret-read');

    const safeCmdRes = await testSingleTarget({ cmd: 'pnpm test', cwd: dir });
    expect(safeCmdRes.decision).toBe('allow');
    expect(safeCmdRes.matchedRuleId).toBeUndefined();

    const fileRes = await testSingleTarget({
      file: path.join(linkDir, '.env'),
      action: 'read',
      cwd: dir,
    });
    expect(fileRes.decision).toBe('block');
    expect(fileRes.matchedRuleId).toBe('protect-env-files');
    expect(fileRes.canonicalPath?.replace(/\\/g, '/')).toContain('/secrets/.env');

    const writeConfigRes = await testSingleTarget({
      file: path.join(dir, 'hookguard.yaml'),
      action: 'write',
      cwd: dir,
    });
    expect(writeConfigRes.decision).toBe('block');
    expect(writeConfigRes.matchedRuleId).toBe('protect-hookguard-files');
  });

  it('replays recorded SQLite tool events against updated hookguard.yaml as a dry-run diff', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    // Record an allowed command (`git push origin feat/x`) using default recommended config
    const checkRes = spawnSync(process.execPath, [CLI_PATH, 'check'], {
      cwd: dir,
      input: JSON.stringify({
        conversationId: 'replay-sess',
        hookEventName: 'PreToolUse',
        cwd: dir,
        toolCall: { id: 'c1', name: 'run_command', args: { CommandLine: 'git push origin feat/x' } },
      }),
      encoding: 'utf8',
      env: { ...process.env, HOOKGUARD_DB: dbPath },
    });
    expect(checkRes.status).toBe(0);
    expect(JSON.parse(checkRes.stdout.trim()).decision).toBe('allow');

    // Now enable autonomous preset in hookguard.yaml (which blocks git push)
    fs.writeFileSync(
      path.join(dir, 'hookguard.yaml'),
      `version: 1
mode: enforce
presets:
  - recommended
  - autonomous
`,
      'utf8',
    );

    const diff = await replayStoredEvents({ cwd: dir, dbPath });
    expect(diff.totalReplayed).toBe(1);
    expect(diff.changedCount).toBe(1);
    expect(diff.newlyBlocked).toBe(1);
    expect(diff.changes[0]?.oldDecision).toBe('allow');
    expect(diff.changes[0]?.newDecision).toBe('block');
    expect(diff.changes[0]?.newRuleId).toBe('autonomous-block-git-push');

    // Verify CLI --replay --json works end-to-end
    const cliReplay = spawnSync(process.execPath, [CLI_PATH, 'test', '--replay', '--json'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, HOOKGUARD_DB: dbPath },
    });
    expect(cliReplay.status).toBe(0);
    const parsed = JSON.parse(cliReplay.stdout) as { newlyBlocked: number; changedCount: number };
    expect(parsed.changedCount).toBe(1);
    expect(parsed.newlyBlocked).toBe(1);
  });

  it('exits with code 1 when neither --cmd, --file, nor --replay is provided', () => {
    const res = spawnSync(process.execPath, [CLI_PATH, 'test'], { encoding: 'utf8' });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('Usage: hookguard test');
  });
});

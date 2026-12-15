import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initHookGuard, runInitCommand } from '../src/commands/init.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-init-'));
  tempDirs.push(dir);
  return dir;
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

describe('hookguard init', () => {
  it('auto-detects only installed agents from workspace or homeDir without polluting clean repos', () => {
    const dir = makeTempDir();
    const fakeHome = makeTempDir();

    // Simulate a developer who has Cursor installed globally (~/.cursor) and .agents in the repo
    fs.mkdirSync(path.join(fakeHome, '.cursor'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents'), { recursive: true });

    const res = initHookGuard({ cwd: dir, homeDir: fakeHome, agent: 'all' });

    expect(res.configCreated).toBe(true);
    expect(res.fallbackAgentUsed).toBeUndefined();
    expect(res.wiredAgents).toEqual(['antigravity', 'cursor']);
    expect(fs.existsSync(path.join(dir, 'hookguard.yaml'))).toBe(true);
    expect(fs.existsSync(path.join(dir, '.agents', 'hooks.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, '.cursor', 'hooks.json'))).toBe(true);

    // Must NOT pollute workspace with unrequested agent directories
    expect(fs.existsSync(path.join(dir, '.claude'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.codex'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.gemini'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.opencode'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.windsurf'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.clinerules'))).toBe(false);
  });

  it('falls back gracefully to Claude Code when zero agents are detected in cwd or homeDir', async () => {
    const dir = makeTempDir();
    const emptyHome = makeTempDir();

    let stdoutBuf = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdoutBuf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write);

    await runInitCommand({ cwd: dir, homeDir: emptyHome, agent: 'all' });

    expect(fs.existsSync(path.join(dir, 'hookguard.yaml'))).toBe(true);
    expect(fs.existsSync(path.join(dir, '.claude', 'settings.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, '.agents'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.cursor'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.codex'))).toBe(false);
    expect(stdoutBuf).toContain('hookguard init --agent');
  });

  it('prints a prominent [WARN] banner when hookguard is missing from PATH (npx trap defense)', async () => {
    const dir = makeTempDir();
    const emptyHome = makeTempDir();

    let stdoutBuf = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdoutBuf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write);

    await runInitCommand({
      cwd: dir,
      homeDir: emptyHome,
      agent: 'claude-code',
      pathEnv: '',
    });

    expect(stdoutBuf).toContain('[WARN]');
    expect(stdoutBuf).toContain('npm install -g hookguard-cli');
    expect(stdoutBuf).toContain('hookguard doctor');
  });

  it('installs complete hooks (including Cursor beforeMCPExecution & afterMCPExecution) via explicit --agent', () => {
    const dir = makeTempDir();
    const fakeHome = makeTempDir();

    initHookGuard({ cwd: dir, homeDir: fakeHome, agent: 'claude-code' });
    initHookGuard({ cwd: dir, homeDir: fakeHome, agent: 'antigravity' });
    initHookGuard({ cwd: dir, homeDir: fakeHome, agent: 'cursor' });
    initHookGuard({ cwd: dir, homeDir: fakeHome, agent: 'codex' });

    const claudeSettings = JSON.parse(
      fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'),
    );
    expect(claudeSettings.hooks.PreToolUse[0].hooks[0].command).toContain('hookguard check');
    expect(claudeSettings.hooks.PostToolUse[0].hooks[0].command).toContain('hookguard log');

    const agyHooks = JSON.parse(
      fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf8'),
    );
    expect(agyHooks.hookguard.enabled).toBe(true);
    expect(agyHooks.hookguard.PreInvocation[0].command).toContain(
      'hookguard advise --adapter antigravity',
    );
    expect(agyHooks.hookguard.PreToolUse[0].hooks[0].command).toContain('hookguard check');
    expect(agyHooks.hookguard.PostToolUse[0].hooks[0].command).toContain('hookguard log');

    const cursorHooks = JSON.parse(
      fs.readFileSync(path.join(dir, '.cursor', 'hooks.json'), 'utf8'),
    );
    expect(cursorHooks.version).toBe(1);
    expect(cursorHooks.hooks.beforeShellExecution[0].command).toContain(
      'hookguard check --adapter cursor',
    );
    expect(cursorHooks.hooks.beforeReadFile[0].command).toContain(
      'hookguard check --adapter cursor',
    );
    expect(cursorHooks.hooks.beforeMCPExecution[0].command).toContain(
      'hookguard check --adapter cursor',
    );
    expect(cursorHooks.hooks.afterShellExecution[0].command).toContain(
      'hookguard log --adapter cursor',
    );
    expect(cursorHooks.hooks.afterFileEdit[0].command).toContain(
      'hookguard log --adapter cursor',
    );
    expect(cursorHooks.hooks.afterMCPExecution[0].command).toContain(
      'hookguard log --adapter cursor',
    );

    const codexHooks = JSON.parse(
      fs.readFileSync(path.join(dir, '.codex', 'hooks.json'), 'utf8'),
    );
    expect(codexHooks.hooks.PreToolUse[0].hooks[0].command).toContain(
      'hookguard check --adapter codex',
    );
    expect(codexHooks.hooks.PostToolUse[0].hooks[0].command).toContain(
      'hookguard log --adapter codex',
    );
  });

  it('safely merges into existing settings without duplicating HookGuard entries and upgrades legacy Cursor hooks with MCP hooks', () => {
    const dir = makeTempDir();
    const claudePath = path.join(dir, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(claudePath), { recursive: true });
    fs.writeFileSync(
      claudePath,
      JSON.stringify({
        theme: 'dark',
        hooks: {
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo existing' }] }],
        },
      }),
    );

    initHookGuard({ cwd: dir, agent: 'claude-code' });
    initHookGuard({ cwd: dir, agent: 'claude-code' });

    const merged = JSON.parse(fs.readFileSync(claudePath, 'utf8'));
    expect(merged.theme).toBe('dark');
    expect(merged.hooks.PreToolUse).toHaveLength(2);
    expect(merged.hooks.PostToolUse).toHaveLength(1);

    // Legacy Cursor hooks.json missing beforeMCPExecution / afterMCPExecution gets upgraded cleanly
    const cursorPath = path.join(dir, '.cursor', 'hooks.json');
    fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
    fs.writeFileSync(
      cursorPath,
      JSON.stringify({
        version: 1,
        hooks: {
          beforeShellExecution: [{ command: 'hookguard check --adapter cursor', timeout: 10 }],
          beforeReadFile: [{ command: 'hookguard check --adapter cursor', timeout: 10 }],
          afterShellExecution: [{ command: 'hookguard log --adapter cursor', timeout: 10 }],
          afterFileEdit: [{ command: 'hookguard log --adapter cursor', timeout: 10 }],
        },
      }),
      'utf8',
    );

    const cursorUpgrade = initHookGuard({ cwd: dir, agent: 'cursor' });
    expect(cursorUpgrade.updatedFiles).toContain(cursorPath);
    const upgradedCursor = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));
    expect(upgradedCursor.hooks.beforeShellExecution).toHaveLength(1);
    expect(upgradedCursor.hooks.beforeMCPExecution).toHaveLength(1);
    expect(upgradedCursor.hooks.afterMCPExecution).toHaveLength(1);
  });

  it('upgrades existing Antigravity hooks.json by adding PreInvocation advise hook without duplicating PreToolUse/PostToolUse', () => {
    const dir = makeTempDir();
    const agyPath = path.join(dir, '.agents', 'hooks.json');
    fs.mkdirSync(path.dirname(agyPath), { recursive: true });
    fs.writeFileSync(
      agyPath,
      JSON.stringify({
        hookguard: {
          enabled: true,
          PreToolUse: [
            {
              matcher: '*',
              hooks: [
                { type: 'command', command: 'hookguard check --adapter antigravity', timeout: 10 },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: '*',
              hooks: [
                { type: 'command', command: 'hookguard log --adapter antigravity', timeout: 10 },
              ],
            },
          ],
        },
      }),
      'utf8',
    );

    const firstUpgrade = initHookGuard({ cwd: dir, agent: 'antigravity' });
    expect(firstUpgrade.updatedFiles).toContain(agyPath);

    const secondUpgrade = initHookGuard({ cwd: dir, agent: 'antigravity' });
    expect(secondUpgrade.updatedFiles).not.toContain(agyPath);

    const parsed = JSON.parse(fs.readFileSync(agyPath, 'utf8'));
    expect(parsed.hookguard.PreInvocation).toHaveLength(1);
    expect(parsed.hookguard.PreInvocation[0].command).toBe('hookguard advise --adapter antigravity');
    expect(parsed.hookguard.PreToolUse).toHaveLength(1);
    expect(parsed.hookguard.PostToolUse).toHaveLength(1);
  });
});

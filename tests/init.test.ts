import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initHookGuard } from '../src/commands/init.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-init-'));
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

describe('hookguard init', () => {
  it('creates hookguard.yaml and installs hooks for Claude Code, Antigravity, Cursor, and Codex CLI', () => {
    const dir = makeTempDir();
    const res = initHookGuard({ cwd: dir, agent: 'all' });

    expect(res.configCreated).toBe(true);
    expect(fs.existsSync(path.join(dir, 'hookguard.yaml'))).toBe(true);

    const claudeSettings = JSON.parse(
      fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'),
    );
    expect(claudeSettings.hooks.PreToolUse[0].hooks[0].command).toContain('hookguard check');
    expect(claudeSettings.hooks.PostToolUse[0].hooks[0].command).toContain('hookguard log');

    const agyHooks = JSON.parse(
      fs.readFileSync(path.join(dir, '.agents', 'hooks.json'), 'utf8'),
    );
    expect(agyHooks.hookguard.enabled).toBe(true);
    expect(agyHooks.hookguard.PreToolUse[0].hooks[0].command).toContain('hookguard check');
    expect(agyHooks.hookguard.PostToolUse[0].hooks[0].command).toContain('hookguard log');

    const cursorHooks = JSON.parse(
      fs.readFileSync(path.join(dir, '.cursor', 'hooks.json'), 'utf8'),
    );
    expect(cursorHooks.version).toBe(1);
    expect(cursorHooks.hooks.beforeShellExecution[0].command).toContain('hookguard check --adapter cursor');
    expect(cursorHooks.hooks.beforeReadFile[0].command).toContain('hookguard check --adapter cursor');
    expect(cursorHooks.hooks.afterShellExecution[0].command).toContain('hookguard log --adapter cursor');
    expect(cursorHooks.hooks.afterFileEdit[0].command).toContain('hookguard log --adapter cursor');

    const codexHooks = JSON.parse(
      fs.readFileSync(path.join(dir, '.codex', 'hooks.json'), 'utf8'),
    );
    expect(codexHooks.hooks.PreToolUse[0].hooks[0].command).toContain('hookguard check --adapter codex');
    expect(codexHooks.hooks.PostToolUse[0].hooks[0].command).toContain('hookguard log --adapter codex');
  });

  it('safely merges into existing settings without duplicating HookGuard entries', () => {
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
  });
});

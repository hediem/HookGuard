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
    expect(agyHooks.hookguard.PreInvocation[0].command).toContain(
      'hookguard advise --adapter antigravity',
    );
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
              hooks: [{ type: 'command', command: 'hookguard check --adapter antigravity', timeout: 10 }],
            },
          ],
          PostToolUse: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: 'hookguard log --adapter antigravity', timeout: 10 }],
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

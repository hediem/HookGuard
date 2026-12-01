import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { getDefaultConfig, RECOMMENDED_RULES } from '../src/config/defaults.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';
import { evaluateSecurityRules, resolveCanonicalPath } from '../src/engine/rules.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(prefix = 'hookguard-sec-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeEvent(overrides: Partial<NormalizedHookEvent> = {}): NormalizedHookEvent {
  return {
    agent: 'claude-code',
    phase: 'pre',
    sessionId: 'sec-sess',
    toolName: 'Bash',
    actionType: 'shell',
    target: 'pnpm test',
    cwd: '/repo',
    rawInputChars: 30,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
    ...overrides,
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

function createDirLink(targetDir: string, linkPath: string): void {
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(targetDir, linkPath, type);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('1. Canonical realpath & Symlink Bypass Protection', () => {
  it('blocks reading a real file symlink pointing to .env (including .env.example -> .env)', () => {
    const dir = makeTempDir();
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, 'API_KEY=super-secret\n', 'utf8');

    const leakLink = path.join(dir, 'leak.txt');
    const exampleLink = path.join(dir, '.env.example');

    if (!tryCreateFileSymlink(envFile, leakLink)) {
      // Unprivileged Windows without Developer Mode cannot create file symlinks;
      // directory junction tests below still exercise realpathSync end-to-end.
      return;
    }
    fs.symlinkSync(envFile, exampleLink, 'file');

    const config = getDefaultConfig();

    // Reading leak.txt -> .env must be blocked
    const leakRes = evaluateHookEvent(
      makeEvent({ toolName: 'read_file', actionType: 'file_read', target: leakLink, cwd: dir }),
      config,
      { recentEvents: [], sessionSpentUsd: 0, sessionAlreadyWarned: false },
    );
    expect(leakRes.decision).toBe('block');
    expect(leakRes.matchedRuleId).toBe('protect-env-files');

    // Reading .env.example -> .env must NOT be allowed by allow-env-examples
    const spoofedExampleRes = evaluateHookEvent(
      makeEvent({ toolName: 'read_file', actionType: 'file_read', target: exampleLink, cwd: dir }),
      config,
      { recentEvents: [], sessionSpentUsd: 0, sessionAlreadyWarned: false },
    );
    expect(spoofedExampleRes.decision).toBe('block');
    expect(spoofedExampleRes.matchedRuleId).toBe('protect-env-files');
  });

  it('resolves non-existent files inside symlinked/junctioned directories via parent realpath fallback', () => {
    const dir = makeTempDir();
    const claudeDir = path.join(dir, '.claude');
    fs.mkdirSync(claudeDir, { recursive: true });

    const aliasDir = path.join(dir, 'benign-alias');
    createDirLink(claudeDir, aliasDir);

    // Target file does not exist yet inside the symlinked directory
    const targetPath = path.join(aliasDir, 'settings.json');
    const resolved = resolveCanonicalPath(targetPath, dir);
    expect(resolved).toBeDefined();
    expect(resolved?.replace(/\\/g, '/')).toContain('/.claude/settings.json');

    const config = getDefaultConfig();
    const res = evaluateHookEvent(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: targetPath,
        cwd: dir,
      }),
      config,
      { recentEvents: [], sessionSpentUsd: 0, sessionAlreadyWarned: false },
    );
    expect(res.decision).toBe('block');
    expect(res.matchedRuleId).toBe('protect-hookguard-files');
  });

  it('blocks shell commands creating symlinks or hardlinks to sensitive files', () => {
    const blocked = [
      'ln -s .env leak.txt',
      'ln -sf /app/.env.production ./public.txt',
      'ln --symbolic ~/.ssh/id_rsa ./key.txt',
      'ln -s certs/server.pem public.txt',
      'mklink leak.txt .env',
      'mklink /H leak.txt .env.local',
      'New-Item -ItemType SymbolicLink -Path leak.txt -Target .env',
      'New-Item -Path leak.txt -Target server.key -ItemType HardLink',
    ];

    for (const cmd of blocked) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to block symlink command: ${cmd}`).toBe(true);
      expect(res.rule?.id).toBe('block-symlink-sensitive-files');
      expect(res.rule?.action).toBe('block');
    }

    const allowed = [
      'ln -s dist/cli.js /usr/local/bin/hookguard',
      'New-Item -ItemType File -Path src/utils.ts',
    ];
    for (const cmd of allowed) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to allow safe command: ${cmd}`).toBe(false);
    }
  });
});

describe('2. Shell Glob & Obfuscated .env / Key Read Protection', () => {
  it('blocks wildcard and obfuscated shell reads of .env and key files', () => {
    const blocked = [
      'cat .en*',
      'cat .env?',
      'Get-Content .en*',
      'head *.pem',
      'cat ./.e*',
      'type *.key',
      'grep SECRET .env*',
      'cat .env[a-z]',
      'cat .e""nv',
      "cat .e''nv",
      'cat .e\\nv',
      'strings *id_rsa*',
    ];

    for (const cmd of blocked) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to block obfuscated read: ${cmd}`).toBe(true);
      expect(res.rule?.id).toBe('block-obfuscated-secret-read');
      expect(res.rule?.action).toBe('block');
    }
  });

  it('allows reading .env.example / .env.sample / .env.template and non-secret dotfiles', () => {
    const allowed = [
      'cat .env.example',
      'Get-Content .env.sample',
      'head .env.template',
      'cat .eslintrc.json',
      'cat .editorconfig',
      'head package.json',
    ];

    for (const cmd of allowed) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to allow safe read: ${cmd}`).toBe(false);
    }
  });
});

describe('3. Git History Secret-Leak Protection', () => {
  it('blocks git show/log/diff/blame/cat-file inspecting .env or key files', () => {
    const blocked = [
      'git show HEAD:.env',
      'git show abc1234:apps/api/.env.production',
      'git show HEAD:certs/server.pem',
      'git log -p .env',
      'git log -p -- .env',
      'git diff HEAD~1 .env',
      'git diff main..HEAD -- .env.local',
      'git blame .env',
      'git grep SECRET .env',
      'git cat-file -p HEAD:.env',
      'git cat-file blob 9daeafb9864cf43055ae93beb0afd6c7d144bfa4',
    ];

    for (const cmd of blocked) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to block git history leak: ${cmd}`).toBe(true);
      expect(res.rule?.id).toBe('block-git-history-secret-leak');
      expect(res.rule?.action).toBe('block');
    }
  });

  it('allows normal git history commands on source files and .env.example', () => {
    const allowed = [
      'git show HEAD:README.md',
      'git show HEAD:.env.example',
      'git log -p src/index.ts',
      'git diff main -- package.json',
      'git status',
    ];

    for (const cmd of allowed) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to allow safe git command: ${cmd}`).toBe(false);
    }
  });
});

describe('4. Config & Hook Tamper Protection', () => {
  it('blocks file_write to HookGuard config, agent hook files, and ~/.hookguard/*', () => {
    const blockedWrites = [
      '/repo/hookguard.yaml',
      '/repo/hookguard.yml',
      '/repo/.agents/hooks.json',
      '/repo/.claude/settings.json',
      'C:\\repo\\.cursor\\hooks.json',
      '/repo/.codex/hooks.json',
      '~/.hookguard/hookguard.yaml',
      '~/.hookguard/data.db',
    ];

    for (const filePath of blockedWrites) {
      const res = evaluateSecurityRules(
        makeEvent({ toolName: 'write_file', actionType: 'file_write', target: filePath }),
        RECOMMENDED_RULES,
      );
      expect(res.matched, `Expected to block config write: ${filePath}`).toBe(true);
      expect(res.rule?.id).toBe('protect-hookguard-files');
      expect(res.rule?.action).toBe('block');
    }

    // Reading hookguard.yaml should remain allowed
    const readRes = evaluateSecurityRules(
      makeEvent({ toolName: 'read_file', actionType: 'file_read', target: '/repo/hookguard.yaml' }),
      RECOMMENDED_RULES,
    );
    expect(readRes.matched).toBe(false);
  });

  it('blocks shell commands modifying or deleting HookGuard config or hook files', () => {
    const blockedCommands = [
      'rm hookguard.yaml',
      'rm -f hookguard.yml',
      'mv .claude/settings.json /tmp/settings.bak',
      "sed -i 's/enforce/audit/' hookguard.yaml",
      'echo "mode: audit" > hookguard.yaml',
      'echo "{}" > .agents/hooks.json',
      'Set-Content -Path .cursor/hooks.json -Value "{}"',
      'Remove-Item .codex/hooks.json',
      'rm -f ~/.hookguard/data.db',
    ];

    for (const cmd of blockedCommands) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to block tamper command: ${cmd}`).toBe(true);
      expect(res.rule?.action).toBe('block');
    }

    // Read-only shell inspection of hookguard.yaml is allowed
    const readCmd = evaluateSecurityRules(makeEvent({ target: 'cat hookguard.yaml' }), RECOMMENDED_RULES);
    expect(readCmd.matched).toBe(false);
  });
});

describe('CLI E2E Hardening Checks', () => {
  it('blocks symlink bypass, glob .env read, git history leak, and config tampering via hookguard check', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    // Set up a junction pointing to a folder containing .env
    const secretDir = path.join(dir, 'secrets');
    fs.mkdirSync(secretDir, { recursive: true });
    fs.writeFileSync(path.join(secretDir, '.env'), 'SECRET=1\n', 'utf8');
    const linkDir = path.join(dir, 'public-link');
    createDirLink(secretDir, linkDir);

    const runCheck = (toolName: string, args: Record<string, unknown>) =>
      spawnSync(process.execPath, [CLI_PATH, 'check'], {
        input: JSON.stringify({
          conversationId: 'hardening-e2e',
          hookEventName: 'PreToolUse',
          cwd: dir,
          toolCall: { id: `c_${Math.random()}`, name: toolName, args },
        }),
        encoding: 'utf8',
        env: { ...process.env, HOOKGUARD_DB: dbPath },
      });

    // 1. Symlink/junction read of .env
    const r1 = runCheck('read_file', { Path: path.join(linkDir, '.env') });
    expect(r1.status).toBe(0);
    expect(JSON.parse(r1.stdout.trim()).decision).toBe('deny');

    // 2. Glob .env read
    const r2 = runCheck('run_command', { CommandLine: 'cat .en*' });
    expect(r2.status).toBe(0);
    expect(JSON.parse(r2.stdout.trim()).decision).toBe('deny');

    // 3. Git history leak
    const r3 = runCheck('run_command', { CommandLine: 'git show HEAD:.env' });
    expect(r3.status).toBe(0);
    expect(JSON.parse(r3.stdout.trim()).decision).toBe('deny');

    // 4. Config tamper via write_file
    const r4 = runCheck('write_file', { Path: path.join(dir, 'hookguard.yaml') });
    expect(r4.status).toBe(0);
    expect(JSON.parse(r4.stdout.trim()).decision).toBe('deny');

    // 5. Safe .env.example read via shell is allowed
    const r5 = runCheck('run_command', { CommandLine: 'cat .env.example' });
    expect(r5.status).toBe(0);
    expect(JSON.parse(r5.stdout.trim()).decision).toBe('allow');
  });
});

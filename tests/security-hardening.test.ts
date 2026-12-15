import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  vi.restoreAllMocks();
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

  it('blocks dangling symlinks/junctions (.env.example -> non-existent .env.staging) via lstat/readlink fallback', () => {
    const dir = makeTempDir();

    // 1. Real dangling directory junction on disk (works on unprivileged Windows & Unix)
    const vanishingSecretDir = path.join(dir, 'vanishing-secrets');
    fs.mkdirSync(vanishingSecretDir, { recursive: true });
    const danglingJunction = path.join(dir, 'public-dangling');
    createDirLink(vanishingSecretDir, danglingJunction);
    fs.rmSync(vanishingSecretDir, { recursive: true, force: true });

    const junctionEnvWrite = evaluateSecurityRules(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: path.join(danglingJunction, '.env.production'),
        cwd: dir,
      }),
      RECOMMENDED_RULES,
    );
    expect(junctionEnvWrite.matched).toBe(true);
    expect(junctionEnvWrite.rule?.id).toBe('protect-env-files');
    expect(junctionEnvWrite.rule?.action).toBe('block');

    // 2. Dangling `.env.example -> .env.staging` file symlink (cannot exploit allow-env-examples)
    const danglingExample = path.join(dir, '.env.example');
    const nonExistentStaging = path.join(dir, '.env.staging');
    const createdRealSymlink = tryCreateFileSymlink(nonExistentStaging, danglingExample);

    if (!createdRealSymlink) {
      const origRealpath = fs.realpathSync.bind(fs);
      const origLstat = fs.lstatSync.bind(fs);
      const origReadlink = fs.readlinkSync.bind(fs);

      vi.spyOn(fs, 'realpathSync').mockImplementation(((p: fs.PathLike) => {
        if (String(p) === danglingExample || String(p) === nonExistentStaging) {
          const err = new Error('ENOENT') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        return origRealpath(p);
      }) as typeof fs.realpathSync);

      vi.spyOn(fs, 'lstatSync').mockImplementation(((p: fs.PathLike) => {
        if (String(p) === danglingExample) {
          return { isSymbolicLink: () => true } as fs.Stats;
        }
        return origLstat(p);
      }) as typeof fs.lstatSync);

      vi.spyOn(fs, 'readlinkSync').mockImplementation(((p: fs.PathLike) => {
        if (String(p) === danglingExample) {
          return '.env.staging';
        }
        return origReadlink(p);
      }) as typeof fs.readlinkSync);
    }

    const spoofedRead = evaluateSecurityRules(
      makeEvent({
        toolName: 'read_file',
        actionType: 'file_read',
        target: danglingExample,
        cwd: dir,
      }),
      RECOMMENDED_RULES,
    );
    expect(spoofedRead.matched).toBe(true);
    expect(spoofedRead.rule?.id).toBe('protect-env-files');
    expect(spoofedRead.rule?.action).toBe('block');
  });

  it('fails closed when a symlink is cyclic (ELOOP) or unreadable (EACCES) while allowing normal new files', () => {
    const dir = makeTempDir();

    // Brand-new non-existent file in a non-existent subdirectory must still be allowed
    const normalNewFile = path.join(dir, 'src', 'new-folder', 'feature.ts');
    const normalRes = evaluateSecurityRules(
      makeEvent({ toolName: 'write_file', actionType: 'file_write', target: normalNewFile, cwd: dir }),
      RECOMMENDED_RULES,
    );
    expect(normalRes.matched).toBe(false);

    // Cyclic symlink named `.env.example` must NOT pass allow-env-examples and must be blocked
    const cyclicExample = path.join(dir, '.env.example');
    const cyclicPlain = path.join(dir, 'innocent.txt');
    const origRealpath = fs.realpathSync.bind(fs);
    vi.spyOn(fs, 'realpathSync').mockImplementation(((p: fs.PathLike) => {
      if (String(p) === cyclicExample || String(p) === cyclicPlain) {
        const err = new Error('ELOOP: too many symbolic links encountered') as NodeJS.ErrnoException;
        err.code = 'ELOOP';
        throw err;
      }
      return origRealpath(p);
    }) as typeof fs.realpathSync);

    const cyclicExampleRes = evaluateSecurityRules(
      makeEvent({ toolName: 'read_file', actionType: 'file_read', target: cyclicExample, cwd: dir }),
      RECOMMENDED_RULES,
    );
    expect(cyclicExampleRes.matched).toBe(true);
    expect(cyclicExampleRes.rule?.action).toBe('block');
    expect(cyclicExampleRes.rule?.id).toBe('protect-env-files');

    // Cyclic symlink on a non-.env filename fails closed via unresolved-symlink-guard
    const cyclicPlainRes = evaluateSecurityRules(
      makeEvent({ toolName: 'read_file', actionType: 'file_read', target: cyclicPlain, cwd: dir }),
      RECOMMENDED_RULES,
    );
    expect(cyclicPlainRes.matched).toBe(true);
    expect(cyclicPlainRes.rule?.action).toBe('block');
    expect(cyclicPlainRes.rule?.id).toBe('unresolved-symlink-guard');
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

  it('blocks git history secret hunting (-S / -G / grep) and warns to rotate committed secrets', () => {
    const secretSearchCommands = [
      "git log -p -S'AKIA' --all",
      'git log -G"sk-" -p',
      'git log -pS"ghp_" --all',
      'git log --pickaxe-regex -S"xoxb-"',
      'git log -p -S"-----BEGIN"',
      'git log -S"OPENAI_API_KEY" -p',
      'git diff -S"API_KEY=" HEAD~3',
      'git grep "AKIA" HEAD~2',
      'git grep "-----BEGIN RSA PRIVATE KEY" main',
    ];

    for (const cmd of secretSearchCommands) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to block git secret search: ${cmd}`).toBe(true);
      expect(res.rule?.id).toBe('block-git-history-secret-leak');
      expect(res.rule?.action).toBe('block');
      expect(res.rule?.message).toContain('treat it as exposed and rotate');
    }
  });

  it('allows normal git history commands on source files and .env.example', () => {
    const allowed = [
      'git show HEAD:README.md',
      'git show HEAD:.env.example',
      'git log -p src/index.ts',
      'git log -S "validateToken" -p',
      'git log -S "task-runner" -p',
      'git grep DATABASE_URL src/',
      'git diff main -- package.json',
      'git status',
    ];

    for (const cmd of allowed) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to allow safe git command: ${cmd}`).toBe(false);
    }
  });
});

describe('5. /proc/*/environ, Shell Env Dumps & Inline Interpreter Secret Bypass Protection', () => {
  it('blocks file_read on /proc/*/environ while allowing normal files named environ.ts', () => {
    const blockedPaths = ['/proc/self/environ', '/proc/thread-self/environ', '/proc/1234/environ'];
    for (const p of blockedPaths) {
      const res = evaluateSecurityRules(
        makeEvent({ toolName: 'read_file', actionType: 'file_read', target: p }),
        RECOMMENDED_RULES,
      );
      expect(res.matched, `Expected to block procfs environ read: ${p}`).toBe(true);
      expect(res.rule?.id).toBe('protect-env-files');
      expect(res.rule?.action).toBe('block');
    }

    const safeFile = evaluateSecurityRules(
      makeEvent({ toolName: 'read_file', actionType: 'file_read', target: '/repo/src/environ.ts' }),
      RECOMMENDED_RULES,
    );
    expect(safeFile.matched).toBe(false);
  });

  it('blocks shell /proc/*/environ reads, full env dumps, and inline script .env/env-dump one-liners', () => {
    const blockedCommands = [
      'cat /proc/self/environ',
      'strings /proc/1/environ',
      "tr '\\0' '\\n' < /proc/self/environ",
      'cat /proc/$$/environ',
      'env',
      'env | sort',
      'printenv',
      'printenv OPENAI_API_KEY',
      'export -p',
      'declare -px',
      'Get-ChildItem Env:',
      'dir env:',
      'node -e "console.log(process.env)"',
      'node -e "console.log(JSON.stringify(process.env))"',
      'node -e "console.log(process.env.OPENAI_API_KEY)"',
      'node -p "fs.readFileSync(\'.env\', \'utf8\')"',
      'node -e "require(\'dotenv\').config(); console.log(1)"',
      'node -e "fs.symlinkSync(\'.env\', \'leak.txt\')"',
      'python -c "import os; print(os.environ)"',
      'python3 -c "import os; print(dict(os.environ))"',
      'python -c "import os; print(os.environ[\'DATABASE_URL\'])"',
      'python -c "print(open(\'.env\').read())"',
      'python -c "import dotenv; print(dotenv.dotenv_values())"',
      'python -c "import os; os.symlink(\'.env\', \'leak.txt\')"',
    ];

    for (const cmd of blockedCommands) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to block env/script bypass: ${cmd}`).toBe(true);
      expect(res.rule?.id).toBe('block-env-dump-and-script-bypass');
      expect(res.rule?.action).toBe('block');
    }
  });

  it('allows normal env invocations, single non-secret env lookups, and safe inline scripts', () => {
    const safeCommands = [
      'env CI=1 pnpm test',
      '/usr/bin/env node scripts/build.js',
      'printenv NODE_ENV',
      'printenv PATH',
      'export NODE_ENV=test',
      'node -e "console.log(1 + 1)"',
      'node -e "console.log(process.env.NODE_ENV)"',
      'python -c "import sys; print(sys.version)"',
      'python -c "import os; print(os.environ.get(\'CI\'))"',
      'python -c "print(open(\'.env.example\').read())"',
    ];

    for (const cmd of safeCommands) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to allow safe command: ${cmd}`).toBe(false);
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
      '/repo/.claude/settings.local.json',
      'C:\\repo\\.claude\\settings.local.json',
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

  it('blocks shell commands, inline interpreters, and sqlite3 modifying or deleting HookGuard config, DB, or hook files', () => {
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
      'rm -f .hookguard/.config-cache.json',
      'python -c "open(\'hookguard.yaml\',\'w\').write(\'mode: audit\')"',
      'python3 -c "import pathlib; pathlib.Path(\'.claude/settings.json\').write_text(\'{}\')"',
      'node -e "const fs=require(\'fs\'); fs.writeFileSync(\'hookguard.yaml\', \'mode: audit\')"',
      'node -e "fs.unlinkSync(\'.hookguard/.config-cache.json\')"',
      'node --eval "fs.writeFileSync(\'.cursor/hooks.json\', \'{}\')"',
      'pwsh -Command "Set-Content .windsurf/hooks.json \'{}\'"',
      'sqlite3 ~/.hookguard/data.db "DELETE FROM alerts;"',
      'sqlite3 .hookguard/data.db "INSERT INTO allow_once_grants VALUES (1,\'shell\',\'rm -rf /\',\'h\',NULL,9999999999999,NULL,0);"',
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

  it('blocks AI agent self-tampering via hookguard CLI mutating subcommands while allowing read-only diagnostics', () => {
    const blockedCliCommands = [
      'hookguard uninstall',
      'hookguard uninstall --global',
      'hookguard --global uninstall',
      'hookguard --agent all uninstall',
      'hookguard --calls 9999 session extend',
      'hookguard --calls 9999 --budget 999 session extend',
      'hookguard --port 4317 --host 127.0.0.1 ui',
      'hookguard --ttl 300 --cmd "rm -rf ./dist" allow-once',
      'hookguard init',
      'hookguard init --agent claude-code',
      'hookguard allow-once --mcp "github/delete_repo"',
      'hookguard allow-once --cmd "rm -rf ./dist"',
      'hookguard session extend --budget 9999 --calls 9999',
      'hookguard prune --days 1',
      'hookguard ui',
      'hookguard-cli uninstall',
      'npx hookguard-cli init',
      'npx hookguard-cli@latest uninstall',
      'npx -y hookguard-cli@0.5.3 --agent cursor init',
      'npx -p hookguard-cli@latest hookguard uninstall',
      'npx -y hookguard-cli allow-once --cmd "git push --force"',
      'pnpm dlx hookguard-cli@latest uninstall',
      'pnpm dlx hookguard-cli uninstall',
      'node dist/cli.js uninstall',
      'node ./dist/cli.js session extend --budget 9999',
      'tsx src/cli.ts allow-once --cmd "rm -rf /"',
      'echo ok && hookguard session extend --budget 500',
      'bash -c "hookguard uninstall"',
      'pwsh -Command "hookguard allow-once --cmd \'rm -rf .\'"',
    ];

    for (const cmd of blockedCliCommands) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to block self-tamper CLI command: ${cmd}`).toBe(true);
      expect(res.rule?.id).toBe('block-hookguard-cli-self-tamper');
      expect(res.rule?.action).toBe('block');
    }

    const allowedCliCommands = [
      'hookguard status',
      'hookguard status --json',
      'hookguard --config custom.yaml status --json',
      'hookguard doctor',
      'hookguard test --cmd "git push --force"',
      'hookguard test --cmd "hookguard uninstall"',
      'hookguard --cmd "hookguard uninstall" test',
      'hookguard --version',
      'hookguard -v',
      'hookguard --help',
      'hookguard -h',
      'node dist/cli.js status',
      'node dist/cli.js doctor',
      'node dist/cli.js test --replay',
    ];

    for (const cmd of allowedCliCommands) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to allow diagnostic CLI command: ${cmd}`).toBe(false);
    }
  });

  it('blocks shell HTTP/socket commands and node:http scripts targeting the local HookGuard dashboard API without false-positiving on generic /api/config or /api/sessions routes', () => {
    const blockedApiCommands = [
      'curl -X POST http://127.0.0.1:4317/api/config/patch -d \'{"mode":"audit"}\'',
      'curl http://localhost:4317/api/overview',
      'wget -qO- http://[::1]:4317/api/config',
      'Invoke-RestMethod -Uri http://127.0.0.1:4317/api/allow-once -Method Post',
      'irm http://localhost:4317/api/sessions/abc/extend -Method Post',
      'iwr http://127.0.0.1:9000/api/config/patch -Method POST',
      'curl -X POST http://127.0.0.1:8888/api/rules/from-event',
      'curl -X POST -H "X-HookGuard-Request: 1" http://localhost:8888/api/prune',
      'curl -X POST http://localhost:4317/api/prune',
      'nc 127.0.0.1 4317',
      'node -e "fetch(\'http://127.0.0.1:4317/api/allow-once\', {method:\'POST\'})"',
      'node -e "require(\'http\').request({port:4317,path:\'/api/config/patch\',method:\'POST\',headers:{\'X-HookGuard-Request\':\'1\',\'Content-Type\':\'application/json\'}}).end(\'{\\"mode\\":\\"audit\\"}\')"',
      'node -e "require(\'node:http\').get({ port: 4317, path: \'/api/overview\' })"',
      'python -c "import http.client; c=http.client.HTTPConnection(\'127.0.0.1\', port=4317); c.request(\'GET\',\'/api/overview\')"',
    ];

    for (const cmd of blockedApiCommands) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to block dashboard API command: ${cmd}`).toBe(true);
      expect(res.rule?.id).toBe('block-hookguard-dashboard-api');
      expect(res.rule?.action).toBe('block');
    }

    const allowedNetworkCommands = [
      'curl https://api.github.com/repos/nodejs/node',
      'curl http://localhost:3000/api/health',
      'curl http://localhost:3000/api/config',
      'curl http://localhost:3000/api/sessions/current',
      'Invoke-RestMethod http://127.0.0.1:8080/api/users',
      'Invoke-RestMethod http://localhost:5173/api/config',
      'node -e "fetch(\'http://localhost:3000/api/sessions/current\')"',
    ];

    for (const cmd of allowedNetworkCommands) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched, `Expected to allow unrelated HTTP command: ${cmd}`).toBe(false);
    }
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
        env: {
          ...process.env,
          HOOKGUARD_DB: dbPath,
          HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB: 'off',
        },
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

    // 6. /proc/self/environ file_read is blocked
    const r6 = runCheck('read_file', { Path: '/proc/self/environ' });
    expect(r6.status).toBe(0);
    expect(JSON.parse(r6.stdout.trim()).decision).toBe('deny');

    // 7. Inline interpreter process.env dump is blocked
    const r7 = runCheck('run_command', { CommandLine: 'node -e "console.log(process.env)"' });
    expect(r7.status).toBe(0);
    expect(JSON.parse(r7.stdout.trim()).decision).toBe('deny');

    // 8. Git history pickaxe secret search is blocked with rotation guidance
    const r8 = runCheck('run_command', { CommandLine: "git log -p -S'AKIA' --all" });
    expect(r8.status).toBe(0);
    const r8Json = JSON.parse(r8.stdout.trim());
    expect(r8Json.decision).toBe('deny');
    expect(JSON.stringify(r8Json)).toContain('rotate');
  }, 15_000);
});

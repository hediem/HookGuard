import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { NormalizedHookEvent } from '../adapters/types.js';
import { getDefaultConfig } from '../config/defaults.js';
import { loadConfig } from '../config/loader.js';
import type { HookGuardConfig } from '../config/schema.js';
import { evaluateHookEvent } from '../engine/evaluator.js';
import { openDatabase, resolveDatabasePath } from '../storage/db.js';

export type DiagnosticStatus = 'pass' | 'warn' | 'fail';

export interface DiagnosticCheck {
  id: string;
  label: string;
  status: DiagnosticStatus;
  detail: string;
  hint?: string;
}

export interface DoctorReport {
  ok: boolean;
  cwd: string;
  checks: DiagnosticCheck[];
}

export interface DoctorCommandOptions {
  cwd?: string;
  configPath?: string;
  dbPath?: string;
  json?: boolean;
}

function parseNodeVersion(version: string): { major: number; minor: number; patch: number } {
  const clean = version.replace(/^v/, '');
  const [major = 0, minor = 0, patch = 0] = clean.split('.').map((n) => Number.parseInt(n, 10) || 0);
  return { major, minor, patch };
}

function findBinaryInPath(binName: string): string | undefined {
  const pathEnv = process.env.PATH || process.env.Path || '';
  if (!pathEnv) return undefined;

  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const candidates =
    process.platform === 'win32'
      ? [`${binName}.cmd`, `${binName}.exe`, `${binName}.ps1`, binName]
      : [binName];

  for (const dir of dirs) {
    for (const candidate of candidates) {
      const fullPath = path.join(dir, candidate);
      try {
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          return fullPath;
        }
      } catch {
        // Ignore unreadable PATH segments
      }
    }
  }
  return undefined;
}

function inspectHookFile(filePath: string): { exists: boolean; validJson: boolean; registered: boolean } {
  if (!fs.existsSync(filePath)) {
    return { exists: false, validJson: false, registered: false };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    JSON.parse(raw);
    return { exists: true, validJson: true, registered: raw.includes('hookguard ') };
  } catch {
    return { exists: true, validJson: false, registered: false };
  }
}

export function runDoctorDiagnostics(options: DoctorCommandOptions = {}): DoctorReport {
  const cwd = options.cwd ?? process.cwd();
  const checks: DiagnosticCheck[] = [];

  // 1. Node.js version check (>= 22.5.0 for built-in node:sqlite)
  const nodeVer = parseNodeVersion(process.version);
  const nodeOk = nodeVer.major > 22 || (nodeVer.major === 22 && nodeVer.minor >= 5);
  checks.push({
    id: 'node-version',
    label: 'Node.js runtime',
    status: nodeOk ? 'pass' : 'fail',
    detail: `${process.version} (requires >=22.5.0 for native node:sqlite)`,
    hint: nodeOk ? undefined : 'Upgrade Node.js to >=22.5.0.',
  });

  // 2. PATH availability
  const binPath = findBinaryInPath('hookguard');
  checks.push({
    id: 'path-binary',
    label: 'CLI on PATH',
    status: binPath ? 'pass' : 'warn',
    detail: binPath ? `Found at ${binPath}` : '"hookguard" not found on PATH',
    hint: binPath ? undefined : 'Install globally with "npm i -g hookguard-cli" or run "npm link".',
  });

  // 3. Configuration validation (hookguard.yaml)
  let activeConfig: HookGuardConfig = getDefaultConfig();
  try {
    const loaded = loadConfig(cwd, options.configPath);
    activeConfig = loaded.config;
    checks.push({
      id: 'config-validation',
      label: 'Configuration (hookguard.yaml)',
      status: loaded.configPath ? 'pass' : 'warn',
      detail: loaded.configPath
        ? `Valid (${loaded.configPath}) — mode=${loaded.config.mode}, presets=[${loaded.config.presets.join(', ')}]`
        : 'No hookguard.yaml found; using built-in defaults',
      hint: loaded.configPath ? undefined : 'Run "hookguard init" to generate hookguard.yaml.',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    checks.push({
      id: 'config-validation',
      label: 'Configuration (hookguard.yaml)',
      status: 'fail',
      detail: `Validation failed: ${msg}`,
      hint: 'Fix syntax or schema errors in hookguard.yaml (runtime falls back to built-in defaults).',
    });
  }

  // 4. Agent hook registrations (project or global)
  const home = os.homedir();
  const codexHome = process.env.CODEX_HOME || path.join(home, '.codex');
  const agentTargets: Array<{ name: string; projectFile: string; globalFile: string }> = [
    {
      name: 'claude-code',
      projectFile: path.join(cwd, '.claude', 'settings.json'),
      globalFile: path.join(home, '.claude', 'settings.json'),
    },
    {
      name: 'antigravity',
      projectFile: path.join(cwd, '.agents', 'hooks.json'),
      globalFile: path.join(home, '.gemini', 'config', 'hooks.json'),
    },
    {
      name: 'cursor',
      projectFile: path.join(cwd, '.cursor', 'hooks.json'),
      globalFile: path.join(home, '.cursor', 'hooks.json'),
    },
    {
      name: 'codex',
      projectFile: path.join(cwd, '.codex', 'hooks.json'),
      globalFile: path.join(codexHome, 'hooks.json'),
    },
    {
      name: 'gemini-cli',
      projectFile: path.join(cwd, '.gemini', 'settings.json'),
      globalFile: path.join(home, '.gemini', 'settings.json'),
    },
    {
      name: 'opencode',
      projectFile: path.join(cwd, '.opencode', 'hooks.json'),
      globalFile: path.join(home, '.config', 'opencode', 'hooks.json'),
    },
    {
      name: 'windsurf',
      projectFile: path.join(cwd, '.windsurf', 'hooks.json'),
      globalFile: path.join(home, '.codeium', 'windsurf', 'hooks.json'),
    },
    {
      name: 'cline',
      projectFile: path.join(cwd, '.clinerules', 'hooks', 'hooks.json'),
      globalFile: path.join(home, '.cline', 'hooks.json'),
    },
  ];

  const registeredAgents: string[] = [];
  const brokenHookFiles: string[] = [];

  for (const agent of agentTargets) {
    const proj = inspectHookFile(agent.projectFile);
    const glob = inspectHookFile(agent.globalFile);

    if (proj.exists && !proj.validJson) brokenHookFiles.push(agent.projectFile);
    if (glob.exists && !glob.validJson) brokenHookFiles.push(agent.globalFile);

    if (proj.registered) {
      registeredAgents.push(`${agent.name} (project)`);
    } else if (glob.registered) {
      registeredAgents.push(`${agent.name} (global)`);
    }
  }

  if (brokenHookFiles.length > 0) {
    checks.push({
      id: 'agent-hooks',
      label: 'Agent hook registrations',
      status: 'fail',
      detail: `Invalid JSON in hook file(s): ${brokenHookFiles.join(', ')}`,
      hint: 'Repair the JSON syntax in the listed hook config file(s) and re-run "hookguard init".',
    });
  } else if (registeredAgents.length > 0) {
    checks.push({
      id: 'agent-hooks',
      label: 'Agent hook registrations',
      status: 'pass',
      detail: `Registered for: ${registeredAgents.join(', ')}`,
    });
  } else {
    checks.push({
      id: 'agent-hooks',
      label: 'Agent hook registrations',
      status: 'warn',
      detail: 'No HookGuard hooks detected in project or global agent configs',
      hint: 'Run "hookguard init" in this project or "hookguard init --global".',
    });
  }

  // 5. SQLite database health
  const dbPath = resolveDatabasePath(options.dbPath);
  try {
    const db = openDatabase(options.dbPath);
    try {
      const modeRow = db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
      const countRow = db.prepare('SELECT COUNT(*) as cnt FROM sessions').get() as { cnt: number };
      checks.push({
        id: 'sqlite-health',
        label: 'SQLite telemetry store',
        status: 'pass',
        detail: `Healthy (${dbPath}) — journal_mode=${modeRow?.journal_mode ?? 'unknown'}, sessions=${countRow.cnt}`,
      });
    } finally {
      db.close();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    checks.push({
      id: 'sqlite-health',
      label: 'SQLite telemetry store',
      status: 'fail',
      detail: `Database check failed (${dbPath}): ${msg}`,
      hint: 'Check filesystem permissions for ~/.hookguard or HOOKGUARD_DB.',
    });
  }

  // 6. Synthetic dry-run self-test
  const selfTestStart = performance.now();
  const baseEvent: NormalizedHookEvent = {
    agent: 'generic',
    phase: 'pre',
    sessionId: 'doctor-self-test',
    toolName: 'Bash',
    actionType: 'shell',
    target: 'rm -rf ./dist',
    cwd,
    rawInputChars: 32,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
  };

  const evalContext = {
    recentEvents: [],
    sessionSpentUsd: 0,
    sessionAlreadyWarned: false,
  };
  const enforceConfig: HookGuardConfig = { ...activeConfig, mode: 'enforce' };
  const destructiveRes = evaluateHookEvent(baseEvent, enforceConfig, evalContext);
  const safeRes = evaluateHookEvent({ ...baseEvent, target: 'pnpm test' }, enforceConfig, evalContext);
  const elapsedMs = Number((performance.now() - selfTestStart).toFixed(2));

  const selfTestOk = destructiveRes.decision === 'block' && safeRes.decision === 'allow';
  checks.push({
    id: 'self-test',
    label: 'Synthetic check self-test',
    status: selfTestOk ? 'pass' : 'fail',
    detail: selfTestOk
      ? `Passed in ${elapsedMs}ms (blocked "rm -rf ./dist", allowed "pnpm test")`
      : `Unexpected decisions: destructive=${destructiveRes.decision}, safe=${safeRes.decision}`,
    hint: selfTestOk ? undefined : 'Check whether recommended rules are disabled in hookguard.yaml.',
  });

  const ok = checks.every((c) => c.status !== 'fail');
  return { ok, cwd, checks };
}

export async function runDoctorCommand(options: DoctorCommandOptions = {}): Promise<void> {
  const report = runDoctorDiagnostics(options);

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write('HookGuard Doctor\n');
    process.stdout.write('================\n');
    for (const check of report.checks) {
      const tag =
        check.status === 'pass' ? '[PASS]' : check.status === 'warn' ? '[WARN]' : '[FAIL]';
      process.stdout.write(`${tag} ${check.label}: ${check.detail}\n`);
      if (check.hint) {
        process.stdout.write(`       Hint: ${check.hint}\n`);
      }
    }
    process.stdout.write(
      `\nOverall: ${report.ok ? 'HEALTHY' : 'ISSUES FOUND'}\n`,
    );
  }

  if (!report.ok) {
    process.exitCode = 1;
  }
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG_YAML } from '../config/defaults.js';
import { findBinaryInPath } from '../utils/path-binary.js';

export type SpecificInitAgent =
  | 'claude-code'
  | 'antigravity'
  | 'cursor'
  | 'codex'
  | 'gemini-cli'
  | 'opencode'
  | 'windsurf'
  | 'cline';

export type InitTarget = 'all' | SpecificInitAgent;

export interface InitCommandOptions {
  cwd?: string;
  homeDir?: string;
  agent?: InitTarget;
  force?: boolean;
  global?: boolean;
  pathEnv?: string;
}

export interface UninstallCommandOptions {
  cwd?: string;
  homeDir?: string;
  agent?: InitTarget;
  global?: boolean;
  removeConfig?: boolean;
  json?: boolean;
}

export interface UninstallResult {
  updatedFiles: string[];
  removedConfigPath?: string;
}

export interface InitResult {
  configPath: string;
  configCreated: boolean;
  updatedFiles: string[];
  wiredAgents: SpecificInitAgent[];
  fallbackAgentUsed?: SpecificInitAgent;
}

function readJsonOrEmpty(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed as Record<string, unknown>;
}

function writeJsonPretty(filePath: string, data: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function hasHookGuardCommand(entries: unknown): boolean {
  if (!Array.isArray(entries)) return false;
  return JSON.stringify(entries).includes('hookguard ');
}

function installClaudeCodeHooks(settingsPath: string): boolean {
  const settings = readJsonOrEmpty(settingsPath);
  const hooks =
    typeof settings.hooks === 'object' && settings.hooks !== null && !Array.isArray(settings.hooks)
      ? (settings.hooks as Record<string, unknown>)
      : {};

  let changed = false;

  const preList = Array.isArray(hooks.PreToolUse) ? [...hooks.PreToolUse] : [];
  if (!hasHookGuardCommand(preList)) {
    preList.push({
      matcher: '*',
      hooks: [
        {
          type: 'command',
          command: 'hookguard check --adapter claude-code',
        },
      ],
    });
    hooks.PreToolUse = preList;
    changed = true;
  }

  const postList = Array.isArray(hooks.PostToolUse) ? [...hooks.PostToolUse] : [];
  if (!hasHookGuardCommand(postList)) {
    postList.push({
      matcher: '*',
      hooks: [
        {
          type: 'command',
          command: 'hookguard log --adapter claude-code',
        },
      ],
    });
    hooks.PostToolUse = postList;
    changed = true;
  }

  if (changed || !fs.existsSync(settingsPath)) {
    settings.hooks = hooks;
    writeJsonPretty(settingsPath, settings);
    return true;
  }

  return false;
}

function installAntigravityHooks(hooksPath: string): boolean {
  const doc = readJsonOrEmpty(hooksPath);
  const existing =
    typeof doc.hookguard === 'object' && doc.hookguard !== null && !Array.isArray(doc.hookguard)
      ? { ...(doc.hookguard as Record<string, unknown>) }
      : null;

  if (existing) {
    let changed = false;
    if (!hasHookGuardCommand(existing.PreInvocation)) {
      const list = Array.isArray(existing.PreInvocation) ? [...existing.PreInvocation] : [];
      list.push({
        type: 'command',
        command: 'hookguard advise --adapter antigravity',
        timeout: 5,
      });
      existing.PreInvocation = list;
      changed = true;
    }
    if (!hasHookGuardCommand(existing.PreToolUse)) {
      const list = Array.isArray(existing.PreToolUse) ? [...existing.PreToolUse] : [];
      list.push({
        matcher: '*',
        hooks: [
          {
            type: 'command',
            command: 'hookguard check --adapter antigravity',
            timeout: 10,
          },
        ],
      });
      existing.PreToolUse = list;
      changed = true;
    }
    if (!hasHookGuardCommand(existing.PostToolUse)) {
      const list = Array.isArray(existing.PostToolUse) ? [...existing.PostToolUse] : [];
      list.push({
        matcher: '*',
        hooks: [
          {
            type: 'command',
            command: 'hookguard log --adapter antigravity',
            timeout: 10,
          },
        ],
      });
      existing.PostToolUse = list;
      changed = true;
    }
    if (!changed) {
      return false;
    }
    doc.hookguard = existing;
    writeJsonPretty(hooksPath, doc);
    return true;
  }

  doc.hookguard = {
    enabled: true,
    PreInvocation: [
      {
        type: 'command',
        command: 'hookguard advise --adapter antigravity',
        timeout: 5,
      },
    ],
    PreToolUse: [
      {
        matcher: '*',
        hooks: [
          {
            type: 'command',
            command: 'hookguard check --adapter antigravity',
            timeout: 10,
          },
        ],
      },
    ],
    PostToolUse: [
      {
        matcher: '*',
        hooks: [
          {
            type: 'command',
            command: 'hookguard log --adapter antigravity',
            timeout: 10,
          },
        ],
      },
    ],
  };

  writeJsonPretty(hooksPath, doc);
  return true;
}

function installCursorHooks(hooksPath: string): boolean {
  const doc = readJsonOrEmpty(hooksPath);
  if (typeof doc.version !== 'number') {
    doc.version = 1;
  }
  const hooks =
    typeof doc.hooks === 'object' && doc.hooks !== null && !Array.isArray(doc.hooks)
      ? (doc.hooks as Record<string, unknown>)
      : {};

  const registrations: Array<{ event: string; command: string }> = [
    { event: 'beforeShellExecution', command: 'hookguard check --adapter cursor' },
    { event: 'beforeReadFile', command: 'hookguard check --adapter cursor' },
    { event: 'beforeMCPExecution', command: 'hookguard check --adapter cursor' },
    { event: 'afterShellExecution', command: 'hookguard log --adapter cursor' },
    { event: 'afterFileEdit', command: 'hookguard log --adapter cursor' },
    { event: 'afterMCPExecution', command: 'hookguard log --adapter cursor' },
  ];

  let changed = false;
  for (const reg of registrations) {
    const list = Array.isArray(hooks[reg.event]) ? [...(hooks[reg.event] as unknown[])] : [];
    if (!hasHookGuardCommand(list)) {
      list.push({
        command: reg.command,
        timeout: 10,
      });
      hooks[reg.event] = list;
      changed = true;
    }
  }

  if (changed || !fs.existsSync(hooksPath)) {
    doc.hooks = hooks;
    writeJsonPretty(hooksPath, doc);
    return true;
  }

  return false;
}

function installCodexHooks(hooksPath: string): boolean {
  const doc = readJsonOrEmpty(hooksPath);
  const hooks =
    typeof doc.hooks === 'object' && doc.hooks !== null && !Array.isArray(doc.hooks)
      ? (doc.hooks as Record<string, unknown>)
      : {};

  let changed = false;

  const preList = Array.isArray(hooks.PreToolUse) ? [...hooks.PreToolUse] : [];
  if (!hasHookGuardCommand(preList)) {
    preList.push({
      matcher: '.*',
      hooks: [
        {
          type: 'command',
          command: 'hookguard check --adapter codex',
          timeout: 10,
        },
      ],
    });
    hooks.PreToolUse = preList;
    changed = true;
  }

  const postList = Array.isArray(hooks.PostToolUse) ? [...hooks.PostToolUse] : [];
  if (!hasHookGuardCommand(postList)) {
    postList.push({
      matcher: '.*',
      hooks: [
        {
          type: 'command',
          command: 'hookguard log --adapter codex',
          timeout: 10,
        },
      ],
    });
    hooks.PostToolUse = postList;
    changed = true;
  }

  if (changed || !fs.existsSync(hooksPath)) {
    doc.hooks = hooks;
    writeJsonPretty(hooksPath, doc);
    return true;
  }

  return false;
}

function installGeminiCliHooks(settingsPath: string): boolean {
  const doc = readJsonOrEmpty(settingsPath);
  const hooks =
    typeof doc.hooks === 'object' && doc.hooks !== null && !Array.isArray(doc.hooks)
      ? (doc.hooks as Record<string, unknown>)
      : {};

  let changed = false;
  const beforeList = Array.isArray(hooks.BeforeTool) ? [...hooks.BeforeTool] : [];
  if (!hasHookGuardCommand(beforeList)) {
    beforeList.push({
      matcher: '*',
      hooks: [{ type: 'command', command: 'hookguard check --adapter gemini-cli', timeout: 10 }],
    });
    hooks.BeforeTool = beforeList;
    changed = true;
  }

  const afterList = Array.isArray(hooks.AfterTool) ? [...hooks.AfterTool] : [];
  if (!hasHookGuardCommand(afterList)) {
    afterList.push({
      matcher: '*',
      hooks: [{ type: 'command', command: 'hookguard log --adapter gemini-cli', timeout: 10 }],
    });
    hooks.AfterTool = afterList;
    changed = true;
  }

  if (changed || !fs.existsSync(settingsPath)) {
    doc.hooks = hooks;
    writeJsonPretty(settingsPath, doc);
    return true;
  }
  return false;
}

function installOpencodeHooks(hooksPath: string): boolean {
  const doc = readJsonOrEmpty(hooksPath);
  const hooks =
    typeof doc.hooks === 'object' && doc.hooks !== null && !Array.isArray(doc.hooks)
      ? (doc.hooks as Record<string, unknown>)
      : {};

  let changed = false;
  const beforeList = Array.isArray(hooks['tool.execute.before'])
    ? [...(hooks['tool.execute.before'] as unknown[])]
    : [];
  if (!hasHookGuardCommand(beforeList)) {
    beforeList.push({ command: 'hookguard check --adapter opencode', timeout: 10 });
    hooks['tool.execute.before'] = beforeList;
    changed = true;
  }

  const afterList = Array.isArray(hooks['tool.execute.after'])
    ? [...(hooks['tool.execute.after'] as unknown[])]
    : [];
  if (!hasHookGuardCommand(afterList)) {
    afterList.push({ command: 'hookguard log --adapter opencode', timeout: 10 });
    hooks['tool.execute.after'] = afterList;
    changed = true;
  }

  if (changed || !fs.existsSync(hooksPath)) {
    doc.hooks = hooks;
    writeJsonPretty(hooksPath, doc);
    return true;
  }
  return false;
}

function installWindsurfHooks(hooksPath: string): boolean {
  const doc = readJsonOrEmpty(hooksPath);
  const hooks =
    typeof doc.hooks === 'object' && doc.hooks !== null && !Array.isArray(doc.hooks)
      ? (doc.hooks as Record<string, unknown>)
      : {};

  const registrations: Array<{ event: string; command: string }> = [
    { event: 'pre_run_command', command: 'hookguard check --adapter windsurf' },
    { event: 'pre_read_code', command: 'hookguard check --adapter windsurf' },
    { event: 'pre_write_code', command: 'hookguard check --adapter windsurf' },
    { event: 'post_run_command', command: 'hookguard log --adapter windsurf' },
    { event: 'post_write_code', command: 'hookguard log --adapter windsurf' },
  ];

  let changed = false;
  for (const reg of registrations) {
    const list = Array.isArray(hooks[reg.event]) ? [...(hooks[reg.event] as unknown[])] : [];
    if (!hasHookGuardCommand(list)) {
      list.push({ command: reg.command, show_output: true });
      hooks[reg.event] = list;
      changed = true;
    }
  }

  if (changed || !fs.existsSync(hooksPath)) {
    doc.hooks = hooks;
    writeJsonPretty(hooksPath, doc);
    return true;
  }
  return false;
}

function installClineHooks(hooksPath: string): boolean {
  const doc = readJsonOrEmpty(hooksPath);
  const hooks =
    typeof doc.hooks === 'object' && doc.hooks !== null && !Array.isArray(doc.hooks)
      ? (doc.hooks as Record<string, unknown>)
      : {};

  let changed = false;
  const preList = Array.isArray(hooks.PreToolUse) ? [...hooks.PreToolUse] : [];
  if (!hasHookGuardCommand(preList)) {
    preList.push({ command: 'hookguard check --adapter cline', timeout: 10 });
    hooks.PreToolUse = preList;
    changed = true;
  }

  const postList = Array.isArray(hooks.PostToolUse) ? [...hooks.PostToolUse] : [];
  if (!hasHookGuardCommand(postList)) {
    postList.push({ command: 'hookguard log --adapter cline', timeout: 10 });
    hooks.PostToolUse = postList;
    changed = true;
  }

  if (changed || !fs.existsSync(hooksPath)) {
    doc.hooks = hooks;
    writeJsonPretty(hooksPath, doc);
    return true;
  }
  return false;
}

function detectInstalledAgents(
  cwd: string,
  home: string,
  codexHome: string,
  isGlobal: boolean,
): SpecificInitAgent[] {
  const candidates: Array<{
    id: SpecificInitAgent;
    projectDetected: () => boolean;
    globalDetected: () => boolean;
  }> = [
    {
      id: 'claude-code',
      projectDetected: () => fs.existsSync(path.join(cwd, '.claude')),
      globalDetected: () => fs.existsSync(path.join(home, '.claude')),
    },
    {
      id: 'antigravity',
      projectDetected: () => fs.existsSync(path.join(cwd, '.agents')),
      globalDetected: () =>
        fs.existsSync(path.join(home, '.gemini', 'antigravity')) ||
        fs.existsSync(path.join(home, '.gemini', 'config')),
    },
    {
      id: 'cursor',
      projectDetected: () => fs.existsSync(path.join(cwd, '.cursor')),
      globalDetected: () => fs.existsSync(path.join(home, '.cursor')),
    },
    {
      id: 'codex',
      projectDetected: () => fs.existsSync(path.join(cwd, '.codex')),
      globalDetected: () => fs.existsSync(codexHome),
    },
    {
      id: 'gemini-cli',
      projectDetected: () => fs.existsSync(path.join(cwd, '.gemini')),
      globalDetected: () => fs.existsSync(path.join(home, '.gemini', 'settings.json')),
    },
    {
      id: 'opencode',
      projectDetected: () => fs.existsSync(path.join(cwd, '.opencode')),
      globalDetected: () => fs.existsSync(path.join(home, '.config', 'opencode')),
    },
    {
      id: 'windsurf',
      projectDetected: () => fs.existsSync(path.join(cwd, '.windsurf')),
      globalDetected: () => fs.existsSync(path.join(home, '.codeium', 'windsurf')),
    },
    {
      id: 'cline',
      projectDetected: () => fs.existsSync(path.join(cwd, '.clinerules')),
      globalDetected: () => fs.existsSync(path.join(home, '.cline')),
    },
  ];

  const detected: SpecificInitAgent[] = [];
  for (const candidate of candidates) {
    const matched = isGlobal
      ? candidate.globalDetected()
      : candidate.projectDetected() || candidate.globalDetected();
    if (matched) {
      detected.push(candidate.id);
    }
  }

  return detected;
}

export function initHookGuard(options: InitCommandOptions = {}): InitResult {
  const cwd = options.cwd ?? process.cwd();
  const home = options.homeDir ?? os.homedir();
  const agent = options.agent ?? 'all';
  const codexHome = options.homeDir
    ? path.join(home, '.codex')
    : process.env.CODEX_HOME || path.join(home, '.codex');
  const updatedFiles: string[] = [];

  const configDir = options.global
    ? process.env.HOOKGUARD_HOME || path.join(home, '.hookguard')
    : cwd;
  const configPath = path.join(configDir, 'hookguard.yaml');

  let configCreated = false;
  if (!fs.existsSync(configPath) || options.force) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, DEFAULT_CONFIG_YAML, 'utf8');
    configCreated = true;
    updatedFiles.push(configPath);
  }

  let targetAgents: SpecificInitAgent[];
  let fallbackAgentUsed: SpecificInitAgent | undefined;

  if (agent === 'all') {
    const detected = detectInstalledAgents(cwd, home, codexHome, Boolean(options.global));
    if (detected.length > 0) {
      targetAgents = detected;
    } else {
      targetAgents = ['claude-code'];
      fallbackAgentUsed = 'claude-code';
    }
  } else {
    targetAgents = [agent];
  }

  const targetSet = new Set<SpecificInitAgent>(targetAgents);

  if (targetSet.has('claude-code')) {
    const claudePath = options.global
      ? path.join(home, '.claude', 'settings.json')
      : path.join(cwd, '.claude', 'settings.json');
    if (installClaudeCodeHooks(claudePath)) {
      updatedFiles.push(claudePath);
    }
  }

  if (targetSet.has('antigravity')) {
    const agyPath = options.global
      ? path.join(home, '.gemini', 'config', 'hooks.json')
      : path.join(cwd, '.agents', 'hooks.json');
    if (installAntigravityHooks(agyPath)) {
      updatedFiles.push(agyPath);
    }
  }

  if (targetSet.has('cursor')) {
    const cursorPath = options.global
      ? path.join(home, '.cursor', 'hooks.json')
      : path.join(cwd, '.cursor', 'hooks.json');
    if (installCursorHooks(cursorPath)) {
      updatedFiles.push(cursorPath);
    }
  }

  if (targetSet.has('codex')) {
    const codexPath = options.global
      ? path.join(codexHome, 'hooks.json')
      : path.join(cwd, '.codex', 'hooks.json');
    if (installCodexHooks(codexPath)) {
      updatedFiles.push(codexPath);
    }
  }

  if (targetSet.has('gemini-cli')) {
    const geminiPath = options.global
      ? path.join(home, '.gemini', 'settings.json')
      : path.join(cwd, '.gemini', 'settings.json');
    if (installGeminiCliHooks(geminiPath)) {
      updatedFiles.push(geminiPath);
    }
  }

  if (targetSet.has('opencode')) {
    const opencodePath = options.global
      ? path.join(home, '.config', 'opencode', 'hooks.json')
      : path.join(cwd, '.opencode', 'hooks.json');
    if (installOpencodeHooks(opencodePath)) {
      updatedFiles.push(opencodePath);
    }
  }

  if (targetSet.has('windsurf')) {
    const windsurfPath = options.global
      ? path.join(home, '.codeium', 'windsurf', 'hooks.json')
      : path.join(cwd, '.windsurf', 'hooks.json');
    if (installWindsurfHooks(windsurfPath)) {
      updatedFiles.push(windsurfPath);
    }
  }

  if (targetSet.has('cline')) {
    const clinePath = options.global
      ? path.join(home, '.cline', 'hooks.json')
      : path.join(cwd, '.clinerules', 'hooks', 'hooks.json');
    if (installClineHooks(clinePath)) {
      updatedFiles.push(clinePath);
    }
  }

  return {
    configPath,
    configCreated,
    updatedFiles,
    wiredAgents: targetAgents,
    fallbackAgentUsed,
  };
}

function stripHookGuardEntries(list: unknown): { next: unknown[]; removed: boolean } {
  if (!Array.isArray(list)) return { next: [], removed: false };
  const next = list.filter((entry) => !JSON.stringify(entry).includes('hookguard '));
  return { next, removed: next.length !== list.length };
}

function cleanAgentHooksJson(filePath: string, isAntigravity = false): boolean {
  if (!fs.existsSync(filePath)) return false;
  const doc = readJsonOrEmpty(filePath);
  let changed = false;

  if (isAntigravity) {
    if (doc.hookguard && JSON.stringify(doc.hookguard).includes('hookguard ')) {
      delete doc.hookguard;
      changed = true;
    }
  } else if (typeof doc.hooks === 'object' && doc.hooks !== null && !Array.isArray(doc.hooks)) {
    const hooks = doc.hooks as Record<string, unknown>;
    for (const key of Object.keys(hooks)) {
      const { next, removed } = stripHookGuardEntries(hooks[key]);
      if (removed) {
        if (next.length > 0) {
          hooks[key] = next;
        } else {
          delete hooks[key];
        }
        changed = true;
      }
    }
    if (changed && Object.keys(hooks).length === 0) {
      delete doc.hooks;
    }
  }

  if (changed) {
    writeJsonPretty(filePath, doc);
  }
  return changed;
}

export function uninstallHookGuard(options: UninstallCommandOptions = {}): UninstallResult {
  const cwd = options.cwd ?? process.cwd();
  const home = options.homeDir ?? os.homedir();
  const agent = options.agent ?? 'all';
  const codexHome = options.homeDir
    ? path.join(home, '.codex')
    : process.env.CODEX_HOME || path.join(home, '.codex');

  const targets: Array<{ id: Exclude<InitTarget, 'all'>; path: string; antigravity?: boolean }> = [
    {
      id: 'claude-code',
      path: options.global ? path.join(home, '.claude', 'settings.json') : path.join(cwd, '.claude', 'settings.json'),
    },
    {
      id: 'antigravity',
      path: options.global ? path.join(home, '.gemini', 'config', 'hooks.json') : path.join(cwd, '.agents', 'hooks.json'),
      antigravity: true,
    },
    {
      id: 'cursor',
      path: options.global ? path.join(home, '.cursor', 'hooks.json') : path.join(cwd, '.cursor', 'hooks.json'),
    },
    {
      id: 'codex',
      path: options.global ? path.join(codexHome, 'hooks.json') : path.join(cwd, '.codex', 'hooks.json'),
    },
    {
      id: 'gemini-cli',
      path: options.global ? path.join(home, '.gemini', 'settings.json') : path.join(cwd, '.gemini', 'settings.json'),
    },
    {
      id: 'opencode',
      path: options.global
        ? path.join(home, '.config', 'opencode', 'hooks.json')
        : path.join(cwd, '.opencode', 'hooks.json'),
    },
    {
      id: 'windsurf',
      path: options.global
        ? path.join(home, '.codeium', 'windsurf', 'hooks.json')
        : path.join(cwd, '.windsurf', 'hooks.json'),
    },
    {
      id: 'cline',
      path: options.global
        ? path.join(home, '.cline', 'hooks.json')
        : path.join(cwd, '.clinerules', 'hooks', 'hooks.json'),
    },
  ];

  const updatedFiles: string[] = [];
  for (const target of targets) {
    if (agent === 'all' || agent === target.id) {
      if (cleanAgentHooksJson(target.path, Boolean(target.antigravity))) {
        updatedFiles.push(target.path);
      }
    }
  }

  let removedConfigPath: string | undefined;
  if (options.removeConfig) {
    const configDir = options.global
      ? process.env.HOOKGUARD_HOME || path.join(home, '.hookguard')
      : cwd;
    const configPath = path.join(configDir, 'hookguard.yaml');
    if (fs.existsSync(configPath)) {
      fs.unlinkSync(configPath);
      removedConfigPath = configPath;
    }
  }

  return { updatedFiles, removedConfigPath };
}

export async function runUninstallCommand(options: UninstallCommandOptions = {}): Promise<void> {
  const result = uninstallHookGuard(options);
  if (options.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, ...result }, null, 2)}\n`);
    return;
  }

  if (result.updatedFiles.length === 0 && !result.removedConfigPath) {
    process.stdout.write('No HookGuard registrations found to remove.\n');
    return;
  }

  process.stdout.write('HookGuard uninstalled cleanly:\n');
  for (const file of result.updatedFiles) {
    process.stdout.write(`  - Removed hooks from: ${file}\n`);
  }
  if (result.removedConfigPath) {
    process.stdout.write(`  - Deleted config: ${result.removedConfigPath}\n`);
  }
}

export async function runInitCommand(options: InitCommandOptions = {}): Promise<void> {
  const result = initHookGuard(options);
  const hookguardBin = findBinaryInPath('hookguard', options.pathEnv);

  process.stdout.write('HookGuard initialized successfully.\n\n');
  if (result.configCreated) {
    process.stdout.write(`  + Created config: ${result.configPath}\n`);
  } else {
    process.stdout.write(`  = Kept existing config: ${result.configPath} (use --force to overwrite)\n`);
  }

  for (const file of result.updatedFiles) {
    if (file !== result.configPath) {
      process.stdout.write(`  + Configured hooks: ${file}\n`);
    }
  }

  if (result.fallbackAgentUsed) {
    process.stdout.write(
      `\n  ! No existing agent directories detected; wired ${result.fallbackAgentUsed} by default.\n` +
        '    To wire another agent explicitly, run:\n' +
        '      hookguard init --agent <claude-code|antigravity|cursor|codex|gemini-cli|opencode|windsurf|cline>\n',
    );
  }

  if (!hookguardBin) {
    process.stdout.write(
      '\n[WARN] "hookguard" was NOT found on your PATH!\n' +
        '       Agent lifecycle hooks invoke "hookguard" directly from PATH (running via npx alone will fail at hook time).\n' +
        '       Install globally and verify before starting an agent session:\n' +
        '         npm install -g hookguard-cli\n' +
        '         hookguard doctor\n',
    );
  }

  process.stdout.write('\nNext steps:\n');
  process.stdout.write('  1. Review rules and budget limits in hookguard.yaml\n');
  process.stdout.write('  2. Start a new agent session so the agent reloads its hooks config\n');
  if (result.wiredAgents.includes('codex')) {
    process.stdout.write(
      '  3. For Codex CLI: ensure "[features]\\nhooks = true" is enabled in ~/.codex/config.toml and trust this project\n',
    );
    process.stdout.write('  4. Run "hookguard status" or "hookguard ui" to inspect live activity\n');
  } else {
    process.stdout.write('  3. Run "hookguard status" or "hookguard ui" to inspect live activity\n');
  }
}

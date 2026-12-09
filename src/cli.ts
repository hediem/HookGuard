import { parseArgs } from 'node:util';
import type { AgentType } from './adapters/types.js';
import { runAllowOnceCommand } from './commands/allow-once.js';
import { runCheckCommand } from './commands/check.js';
import { runDoctorCommand } from './commands/doctor.js';
import { runInitCommand, type InitTarget } from './commands/init.js';
import { runLogCommand } from './commands/log.js';
import { runStatusCommand } from './commands/status.js';
import { runTestCommand } from './commands/test.js';
import { runUiCommand } from './commands/ui.js';

const HELP_TEXT = `HookGuard - Lightweight local guardrail, loop detector & budget controller for AI coding agents

Usage:
  hookguard <command> [options]

Commands:
  init      Create hookguard.yaml and install hooks for Claude Code, Antigravity, Cursor & Codex CLI
  check     Evaluate a PreToolUse hook payload from stdin and output JSON decision
  log       Record a PostToolUse hook payload from stdin to SQLite
  status    Display recent sessions, budget usage, blocked commands, and alerts
  doctor      Verify runtime, PATH, hook files, config validity, SQLite health, and run a self-test
  test        Dry-run rules against a command/file (--cmd / --file) or replay stored history (--replay)
  allow-once  Grant a short-lived one-time lease to allow a blocked command or file action once
  ui          Launch the local web dashboard (default: http://127.0.0.1:4317)

Options:
  --adapter <name>   Force adapter: claude-code | antigravity | cursor | codex | gemini-cli | opencode | windsurf | cline | generic
  --agent <name>     Target for init: all | claude-code | antigravity | cursor | codex | gemini-cli | opencode | windsurf | cline (default: all)
  --config <path>    Path to hookguard.yaml
  --cmd <command>    Shell command for "hookguard test" or "hookguard allow-once"
  --file <path>      File path for "hookguard test" or "hookguard allow-once"
  --action <type>    File action for --file: read | write (default: read)
  --ttl <seconds>    Lease expiration in seconds for "hookguard allow-once" (default: 300)
  --replay           Replay recorded SQLite events against current hookguard.yaml
  --session <id>     Filter session ID for "hookguard test --replay"
  --port <number>    Port for "hookguard ui"
  --host <address>   Host for "hookguard ui"
  --json             JSON output for "hookguard status", "doctor", and "test"
  --global           Install hooks & config globally for "hookguard init"
  --force            Overwrite existing hookguard.yaml on "hookguard init"
  -h, --help         Show this help message
  -v, --version      Show version
`;

function parseAgentAdapter(value?: string): AgentType | undefined {
  if (
    value === 'claude-code' ||
    value === 'antigravity' ||
    value === 'cursor' ||
    value === 'codex' ||
    value === 'gemini-cli' ||
    value === 'opencode' ||
    value === 'windsurf' ||
    value === 'cline' ||
    value === 'generic'
  ) {
    return value;
  }
  return undefined;
}

function parseInitTarget(value?: string): InitTarget {
  if (
    value === 'claude-code' ||
    value === 'antigravity' ||
    value === 'cursor' ||
    value === 'codex' ||
    value === 'gemini-cli' ||
    value === 'opencode' ||
    value === 'windsurf' ||
    value === 'cline' ||
    value === 'all'
  ) {
    return value;
  }
  return 'all';
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: false,
    options: {
      adapter: { type: 'string' },
      agent: { type: 'string' },
      config: { type: 'string' },
      cmd: { type: 'string' },
      file: { type: 'string' },
      action: { type: 'string' },
      ttl: { type: 'string' },
      replay: { type: 'boolean', default: false },
      session: { type: 'string' },
      port: { type: 'string' },
      host: { type: 'string' },
      limit: { type: 'string' },
      json: { type: 'boolean', default: false },
      global: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });

  if (values.version) {
    process.stdout.write('hookguard 0.4.1\n');
    return;
  }

  const command = positionals[0];
  if (values.help || !command) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  const configPath = typeof values.config === 'string' ? values.config : undefined;
  const adapter = parseAgentAdapter(typeof values.adapter === 'string' ? values.adapter : undefined);

  switch (command) {
    case 'check':
      await runCheckCommand({ adapter, configPath });
      break;
    case 'log':
      await runLogCommand({ adapter, configPath });
      break;
    case 'init':
      await runInitCommand({
        agent: parseInitTarget(typeof values.agent === 'string' ? values.agent : undefined),
        global: Boolean(values.global),
        force: Boolean(values.force),
      });
      break;
    case 'status':
      await runStatusCommand({
        json: Boolean(values.json),
        limit: typeof values.limit === 'string' ? Number(values.limit) : undefined,
        configPath,
      });
      break;
    case 'doctor':
      await runDoctorCommand({
        json: Boolean(values.json),
        configPath,
      });
      break;
    case 'test':
      await runTestCommand({
        cmd: typeof values.cmd === 'string' ? values.cmd : undefined,
        file: typeof values.file === 'string' ? values.file : undefined,
        action: values.action === 'write' ? 'write' : 'read',
        replay: Boolean(values.replay),
        sessionId: typeof values.session === 'string' ? values.session : undefined,
        limit: typeof values.limit === 'string' ? Number(values.limit) : undefined,
        json: Boolean(values.json),
        configPath,
      });
      break;
    case 'allow-once':
      await runAllowOnceCommand({
        cmd: typeof values.cmd === 'string' ? values.cmd : undefined,
        file: typeof values.file === 'string' ? values.file : undefined,
        action: values.action === 'write' ? 'write' : 'read',
        ttlSeconds: typeof values.ttl === 'string' ? Number(values.ttl) : undefined,
        json: Boolean(values.json),
      });
      break;
    case 'ui':
      await runUiCommand({
        port: typeof values.port === 'string' ? Number(values.port) : undefined,
        host: typeof values.host === 'string' ? values.host : undefined,
        configPath,
      });
      break;
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${HELP_TEXT}`);
      process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[HookGuard] Fatal error: ${message}\n`);
  process.exitCode = 1;
});

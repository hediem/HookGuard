import { parseArgs } from 'node:util';
import type { AgentType } from './adapters/types.js';
import type { InitTarget } from './commands/init.js';

const HELP_TEXT = `HookGuard - Lightweight local guardrail, loop detector & budget controller for AI coding agents

Usage:
  hookguard <command> [options]

Commands:
  init        Create hookguard.yaml and install hooks for supported AI coding agents
  uninstall   Cleanly remove HookGuard hooks from agent configuration files
  check       Evaluate a PreToolUse hook payload from stdin and output JSON decision
  log         Record a PostToolUse hook payload from stdin to SQLite
  advise      Non-blocking PreInvocation context advisor (suggests /compact when context is heavy)
  status      Display recent sessions, budget usage, blocked commands, and alerts
  doctor      Verify runtime, PATH, hook files, config validity, SQLite health, and run a self-test
  test        Dry-run rules against a command/file (--cmd / --file) or replay stored history (--replay)
  allow-once  Grant a short-lived one-time lease to allow a blocked command or file action once
  session     Manage sessions (e.g., "hookguard session extend [id] --calls 100 --budget 5")
  prune       Delete telemetry sessions, events, and alerts older than --days (default: 30)
  ui          Launch the local web dashboard (default: http://127.0.0.1:4317)

Options:
  --adapter <name>   Force adapter: claude-code | antigravity | cursor | codex | gemini-cli | opencode | windsurf | cline | generic
  --agent <name>     Target for init/uninstall: all | claude-code | antigravity | cursor | codex | gemini-cli | opencode | windsurf | cline (default: all)
  --config <path>    Path to hookguard.yaml
  --cmd <command>    Shell command for "hookguard test" or "hookguard allow-once"
  --file <path>      File path for "hookguard test" or "hookguard allow-once"
  --mcp <server/tool> MCP tool target for "hookguard test" or "hookguard allow-once"
  --args <json>      Serialized JSON arguments for "hookguard test --mcp"
  --action <type>    File action for --file: read | write (default: read)
  --ttl <seconds>    Lease expiration in seconds for "hookguard allow-once" (default: 300)
  --calls <number>   Extra tool calls to add for "hookguard session extend" (default: 100)
  --budget <usd>     Extra USD budget to add for "hookguard session extend"
  --days <number>    Retention window in days for "hookguard prune" (default: 30)
  --remove-config    Also delete hookguard.yaml during "hookguard uninstall"
  --replay           Replay recorded SQLite events against current hookguard.yaml
  --session <id>     Filter session ID or prefix for "status", "test --replay", or "session extend"
  --alerts <number>  Number of alerts/events to show for "hookguard status" (1-500)
  --blocked          Show blocked events in "hookguard status"
  --port <number>    Port for "hookguard ui"
  --host <address>   Host for "hookguard ui"
  --json             JSON output for status, doctor, test, allow-once, session, prune, and uninstall
  --global           Target global hooks & config for "hookguard init" or "hookguard uninstall"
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
      mcp: { type: 'string' },
      args: { type: 'string' },
      action: { type: 'string' },
      ttl: { type: 'string' },
      calls: { type: 'string' },
      budget: { type: 'string' },
      days: { type: 'string' },
      'remove-config': { type: 'boolean', default: false },
      replay: { type: 'boolean', default: false },
      session: { type: 'string' },
      alerts: { type: 'string' },
      blocked: { type: 'boolean', default: false },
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
    process.stdout.write('hookguard 0.5.6\n');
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
    case 'check': {
      const { runCheckCommand } = await import('./commands/check.js');
      await runCheckCommand({ adapter, configPath });
      break;
    }
    case 'log': {
      const { runLogCommand } = await import('./commands/log.js');
      await runLogCommand({ adapter, configPath });
      break;
    }
    case 'advise': {
      const { runAdviseCommand } = await import('./commands/advise.js');
      await runAdviseCommand({ adapter, configPath });
      break;
    }
    case 'init': {
      const { runInitCommand } = await import('./commands/init.js');
      await runInitCommand({
        agent: parseInitTarget(typeof values.agent === 'string' ? values.agent : undefined),
        global: Boolean(values.global),
        force: Boolean(values.force),
      });
      break;
    }
    case 'uninstall': {
      const { runUninstallCommand } = await import('./commands/init.js');
      await runUninstallCommand({
        agent: parseInitTarget(typeof values.agent === 'string' ? values.agent : undefined),
        global: Boolean(values.global),
        removeConfig: Boolean(values['remove-config']),
        json: Boolean(values.json),
      });
      break;
    }
    case 'status': {
      const { runStatusCommand } = await import('./commands/status.js');
      await runStatusCommand({
        json: Boolean(values.json),
        limit: typeof values.limit === 'string' ? Number(values.limit) : undefined,
        alerts: typeof values.alerts === 'string' ? Number(values.alerts) : undefined,
        session: typeof values.session === 'string' ? values.session : undefined,
        blocked: Boolean(values.blocked),
        configPath,
      });
      break;
    }
    case 'doctor': {
      const { runDoctorCommand } = await import('./commands/doctor.js');
      await runDoctorCommand({
        json: Boolean(values.json),
        configPath,
      });
      break;
    }
    case 'test': {
      const { runTestCommand } = await import('./commands/test.js');
      await runTestCommand({
        cmd: typeof values.cmd === 'string' ? values.cmd : undefined,
        file: typeof values.file === 'string' ? values.file : undefined,
        mcp: typeof values.mcp === 'string' ? values.mcp : undefined,
        argsJson: typeof values.args === 'string' ? values.args : undefined,
        action: values.action === 'write' ? 'write' : 'read',
        replay: Boolean(values.replay),
        sessionId: typeof values.session === 'string' ? values.session : undefined,
        limit: typeof values.limit === 'string' ? Number(values.limit) : undefined,
        json: Boolean(values.json),
        configPath,
      });
      break;
    }
    case 'allow-once': {
      const { runAllowOnceCommand } = await import('./commands/allow-once.js');
      await runAllowOnceCommand({
        cmd: typeof values.cmd === 'string' ? values.cmd : undefined,
        file: typeof values.file === 'string' ? values.file : undefined,
        mcp: typeof values.mcp === 'string' ? values.mcp : undefined,
        action: values.action === 'write' ? 'write' : 'read',
        ttlSeconds: typeof values.ttl === 'string' ? Number(values.ttl) : undefined,
        json: Boolean(values.json),
      });
      break;
    }
    case 'session': {
      const subcommand = positionals[1] ?? 'extend';
      if (subcommand !== 'extend') {
        throw new Error(
          `Unknown session subcommand "${subcommand}". Expected: hookguard session extend [id]`,
        );
      }
      const sessionId =
        typeof values.session === 'string'
          ? values.session
          : typeof positionals[2] === 'string'
            ? positionals[2]
            : undefined;
      const { runSessionExtendCommand } = await import('./commands/session.js');
      await runSessionExtendCommand({
        sessionId,
        addCalls: typeof values.calls === 'string' ? Number(values.calls) : undefined,
        addBudgetUsd: typeof values.budget === 'string' ? Number(values.budget) : undefined,
        json: Boolean(values.json),
      });
      break;
    }
    case 'prune': {
      const { runPruneCommand } = await import('./commands/prune.js');
      await runPruneCommand({
        days: typeof values.days === 'string' ? Number(values.days) : undefined,
        configPath,
        json: Boolean(values.json),
      });
      break;
    }
    case 'ui': {
      const { runUiCommand } = await import('./commands/ui.js');
      await runUiCommand({
        port: typeof values.port === 'string' ? Number(values.port) : undefined,
        host: typeof values.host === 'string' ? values.host : undefined,
        configPath,
      });
      break;
    }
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

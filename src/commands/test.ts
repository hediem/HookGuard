import type { ActionType, Decision, NormalizedHookEvent } from '../adapters/types.js';
import { loadConfig } from '../config/loader.js';
import { evaluateHookEvent } from '../engine/evaluator.js';
import { getCandidateFilePaths, resolveCanonicalPath } from '../engine/rules.js';
import { openDatabase } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';

export interface RuleTestOptions {
  cmd?: string;
  file?: string;
  mcp?: string;
  argsJson?: string;
  action?: 'read' | 'write';
  replay?: boolean;
  sessionId?: string;
  limit?: number;
  cwd?: string;
  configPath?: string;
  dbPath?: string;
  json?: boolean;
}

export interface SingleRuleTestResult {
  mode: 'enforce' | 'audit';
  configPath: string | null;
  actionType: ActionType;
  target: string;
  canonicalPath?: string;
  candidatePaths?: string[];
  decision: Decision;
  matchedRuleId?: string;
  reason?: string;
}

export interface ReplayChange {
  eventId: number;
  sessionId: string;
  actionType: string;
  target: string;
  oldDecision: string;
  newDecision: Decision;
  oldRuleId: string | null;
  newRuleId: string | null;
  reason?: string;
}

export interface ReplayTestResult {
  mode: 'enforce' | 'audit';
  configPath: string | null;
  totalReplayed: number;
  unchanged: number;
  changedCount: number;
  newlyBlocked: number;
  newlyWarned: number;
  newlyAllowed: number;
  changes: ReplayChange[];
}

export async function testSingleTarget(options: RuleTestOptions): Promise<SingleRuleTestResult> {
  const cwd = options.cwd ?? process.cwd();
  const { config, configPath } = await loadConfig(cwd, options.configPath);

  const isCommand = Boolean(options.cmd);
  const isMcp = Boolean(options.mcp);
  const actionType: ActionType = isCommand
    ? 'shell'
    : isMcp
      ? 'mcp'
      : options.action === 'write'
        ? 'file_write'
        : 'file_read';
  const target = (options.cmd ?? options.mcp ?? options.file ?? '').trim();

  const event: NormalizedHookEvent = {
    agent: 'generic',
    phase: 'pre',
    sessionId: 'rule-test-dry-run',
    toolName: isCommand
      ? 'Bash'
      : isMcp
        ? 'call_mcp_tool'
        : actionType === 'file_write'
          ? 'write_file'
          : 'read_file',
    actionType,
    target,
    contentPreview: options.argsJson,
    cwd,
    rawInputChars: target.length + (options.argsJson?.length ?? 0),
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
  };

  const isFileAction = actionType === 'file_read' || actionType === 'file_write';
  const canonicalPath = isFileAction && target ? resolveCanonicalPath(target, cwd) : undefined;
  const candidatePaths = isFileAction && target ? getCandidateFilePaths(target, cwd) : undefined;

  const evalResult = evaluateHookEvent(event, config, {
    recentEvents: [],
    sessionSpentUsd: 0,
    sessionAlreadyWarned: false,
  });

  return {
    mode: config.mode,
    configPath,
    actionType,
    target,
    canonicalPath,
    candidatePaths,
    decision: evalResult.decision,
    matchedRuleId: evalResult.matchedRuleId,
    reason: evalResult.reason,
  };
}

export async function replayStoredEvents(options: RuleTestOptions): Promise<ReplayTestResult> {
  const cwd = options.cwd ?? process.cwd();
  const { config, configPath } = await loadConfig(cwd, options.configPath);
  const limit = options.limit && options.limit > 0 ? options.limit : 200;

  const db = openDatabase(options.dbPath);
  try {
    const repo = new HookGuardRepository(db);
    const events = repo.listToolEvents({
      sessionId: options.sessionId,
      limit,
    });
    const preEvents = events.filter((ev) => ev.phase === 'pre');

    const changes: ReplayChange[] = [];
    let newlyBlocked = 0;
    let newlyWarned = 0;
    let newlyAllowed = 0;

    for (const ev of preEvents) {
      const normalized: NormalizedHookEvent = {
        agent: 'generic',
        phase: 'pre',
        sessionId: ev.session_id,
        toolName: ev.tool_name,
        actionType: ev.action_type as ActionType,
        target: ev.target,
        cwd,
        rawInputChars: ev.target.length,
        rawOutputChars: 0,
        isError: ev.is_error === 1,
        timestamp: ev.created_at,
      };

      const evaluated = evaluateHookEvent(normalized, config, {
        recentEvents: [],
        sessionSpentUsd: 0,
        sessionAlreadyWarned: false,
      });

      const newRuleId = evaluated.matchedRuleId ?? null;
      if (evaluated.decision !== ev.decision || newRuleId !== ev.matched_rule_id) {
        if (evaluated.decision === 'block' && ev.decision !== 'block') newlyBlocked += 1;
        if (evaluated.decision === 'warn' && ev.decision !== 'warn') newlyWarned += 1;
        if (evaluated.decision === 'allow' && ev.decision !== 'allow') newlyAllowed += 1;

        changes.push({
          eventId: ev.id,
          sessionId: ev.session_id,
          actionType: ev.action_type,
          target: ev.target,
          oldDecision: ev.decision,
          newDecision: evaluated.decision,
          oldRuleId: ev.matched_rule_id,
          newRuleId,
          reason: evaluated.reason,
        });
      }
    }

    return {
      mode: config.mode,
      configPath,
      totalReplayed: preEvents.length,
      unchanged: preEvents.length - changes.length,
      changedCount: changes.length,
      newlyBlocked,
      newlyWarned,
      newlyAllowed,
      changes,
    };
  } finally {
    db.close();
  }
}

export async function runTestCommand(options: RuleTestOptions = {}): Promise<void> {
  if (options.replay) {
    const result = await replayStoredEvents(options);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }

    process.stdout.write('HookGuard Rule Replay (Dry-Run)\n');
    process.stdout.write('===============================\n');
    process.stdout.write(`Config:   ${result.configPath ?? '(built-in defaults)'} (mode=${result.mode})\n`);
    process.stdout.write(
      `Replayed: ${result.totalReplayed} | Unchanged: ${result.unchanged} | Changed: ${result.changedCount} (+${result.newlyBlocked} block, +${result.newlyWarned} warn, +${result.newlyAllowed} allow)\n`,
    );

    if (result.changes.length === 0) {
      process.stdout.write('\nNo decision changes detected against recorded history.\n');
      return;
    }

    process.stdout.write('\nChanges:\n');
    for (const c of result.changes) {
      process.stdout.write(
        `  #${c.eventId} [${c.actionType}] ${c.oldDecision} (${c.oldRuleId ?? '-'}) -> ${c.newDecision} (${c.newRuleId ?? '-'}) | ${c.target}\n`,
      );
    }
    return;
  }

  if (!options.cmd && !options.file && !options.mcp) {
    process.stderr.write(
      'Usage: hookguard test --cmd "<command>" | --file "<path>" [--action read|write] | --mcp "<server/tool>" [--args "<json>"] | --replay [--session <id>] [--limit <n>]\n',
    );
    process.exitCode = 1;
    return;
  }

  const result = await testSingleTarget(options);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  process.stdout.write('HookGuard Rule Test\n');
  process.stdout.write('===================\n');
  process.stdout.write(`Config:         ${result.configPath ?? '(built-in defaults)'} (mode=${result.mode})\n`);
  process.stdout.write(`Action:         ${result.actionType}\n`);
  process.stdout.write(`Target:         ${result.target}\n`);
  if (result.canonicalPath) {
    process.stdout.write(`Canonical Path: ${result.canonicalPath}\n`);
  }
  process.stdout.write(`Decision:       ${result.decision.toUpperCase()}\n`);
  process.stdout.write(`Matched Rule:   ${result.matchedRuleId ?? '(none)'}\n`);
  if (result.reason) {
    process.stdout.write(`Reason:         ${result.reason}\n`);
  }
}

import {
  isBookkeepingOrMetaTool,
  type ActionType,
  type AgentType,
  type Decision,
  type NormalizedHookEvent,
} from '../adapters/types.js';
import { loadConfig } from '../config/loader.js';
import type { HookGuardConfig } from '../config/schema.js';
import { evaluateHookEvent } from '../engine/evaluator.js';
import type { HistoricalToolEvent } from '../engine/loop-detector.js';
import { getCandidateFilePaths, resolveCanonicalPath } from '../engine/rules.js';
import { openDatabase } from '../storage/db.js';
import {
  HookGuardRepository,
  type AlertRecord,
  type SessionRecord,
  type ToolEventRecord,
} from '../storage/repository.js';
import {
  extractAntigravityBrainSessionId,
  isGlobalAgentConfigOrHomePath,
} from '../utils/project.js';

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

export interface EvaluatedReplayDiff {
  changes: ReplayChange[];
  newlyBlocked: number;
  newlyWarned: number;
  newlyAllowed: number;
}

/**
 * Shared replay evaluator used by both `hookguard test --replay` and the dashboard
 * `/api/test` History Replay Diff endpoint. Resolves each recorded event's session
 * `workspace_path`, `agent`, `isSubagent`, and `sessionWorkspacePaths` (including parent
 * Antigravity brain scratch roots) via a per-run session cache.
 */
export function evaluateStoredPreEventsReplay(
  repo: HookGuardRepository,
  preEvents: ToolEventRecord[],
  config: HookGuardConfig,
  options: { explicitCwd?: string; fallbackCwd?: string } = {},
): EvaluatedReplayDiff {
  const hasExplicitCwd =
    typeof options.explicitCwd === 'string' && options.explicitCwd.trim().length > 0;
  const fallbackCwd = hasExplicitCwd
    ? options.explicitCwd!
    : options.fallbackCwd || process.cwd();

  const sessionCache = new Map<string, SessionRecord | null>();
  const getCachedSession = (sid: string): SessionRecord | undefined => {
    if (sessionCache.has(sid)) {
      return sessionCache.get(sid) ?? undefined;
    }
    const found = repo.getSession(sid) ?? null;
    sessionCache.set(sid, found);
    return found ?? undefined;
  };

  const resolveReplayWorkspacePaths = (
    sess: SessionRecord | undefined,
    eventCwd: string,
    sid: string,
  ): string[] | undefined => {
    const roots = new Set<string>();
    const addCandidate = (candidate?: string | null) => {
      if (candidate && candidate.trim() && !isGlobalAgentConfigOrHomePath(candidate)) {
        roots.add(candidate.trim());
      }
    };
    addCandidate(sess?.workspace_path);
    addCandidate(sess?.project_id);

    const parentIds = new Set<string>();
    const brainParentId = extractAntigravityBrainSessionId(eventCwd);
    if (brainParentId && brainParentId !== sid) {
      parentIds.add(brainParentId);
    }
    if (sess?.parent_session_id && sess.parent_session_id !== sid) {
      parentIds.add(sess.parent_session_id);
    }
    for (const pid of parentIds) {
      const parentSess = getCachedSession(pid);
      addCandidate(parentSess?.workspace_path);
      addCandidate(parentSess?.project_id);
    }
    return roots.size > 0 ? Array.from(roots) : undefined;
  };

  const recentLimit = Math.max(
    100,
    config.token_misuse.zero_progress_call_threshold + 20,
    (config.token_misuse.warn_cooldown_calls ?? 15) + 30,
  );
  const effectiveTurnLimit = config.budget.max_calls_per_session;

  const isAlertBeforeEvent = (alert: AlertRecord, ev: ToolEventRecord): boolean => {
    if (alert.created_at < ev.created_at) return true;
    if (alert.created_at > ev.created_at) return false;
    return alert.tool_event_id === null || alert.tool_event_id < ev.id;
  };

  const hasTurnWarnBeforeLimit = (alert: AlertRecord, maxCallsLimit: number): boolean => {
    if (!alert.metadata_json) return true;
    try {
      const meta = JSON.parse(alert.metadata_json) as { maxCalls?: unknown };
      return typeof meta.maxCalls === 'number' && meta.maxCalls >= maxCallsLimit;
    } catch {
      return true;
    }
  };

  // Group target events by session and reconstruct each session's exact prefix timeline
  // strictly before (ev.created_at, ev.id) so future events/costs never leak backward.
  interface ReplayPrefixContext {
    recentEvents: HistoricalToolEvent[];
    sessionSpentUsd: number;
    sessionTotalTokens: number;
    sessionCallCount: number;
    sessionOperationalCallCount: number;
    sessionAlreadyWarned: boolean;
    sessionTurnAlreadyWarned: boolean;
  }

  const eventsBySession = new Map<string, ToolEventRecord[]>();
  for (const ev of preEvents) {
    const bucket = eventsBySession.get(ev.session_id);
    if (bucket) {
      bucket.push(ev);
    } else {
      eventsBySession.set(ev.session_id, [ev]);
    }
  }

  const prefixContextByEventId = new Map<number, ReplayPrefixContext>();
  for (const [sid, sessionTargets] of eventsBySession) {
    const sortedTargets = [...sessionTargets].sort((a, b) =>
      a.created_at !== b.created_at ? a.created_at - b.created_at : a.id - b.id,
    );
    const maxTarget = sortedTargets[sortedTargets.length - 1]!;
    const timeline = repo.listSessionPreEventsUpTo(sid, maxTarget.created_at, maxTarget.id);
    const alerts = repo.listSessionAlertsUpTo(sid, maxTarget.created_at);

    const priorEvents: HistoricalToolEvent[] = [];
    let tIdx = 0;
    let aIdx = 0;
    let sessionSpentUsd = 0;
    let sessionTotalTokens = 0;
    let sessionCallCount = 0;
    let sessionOperationalCallCount = 0;
    let sessionAlreadyWarned = false;
    let sessionTurnAlreadyWarned = false;
    const pendingAlerts: AlertRecord[] = [];

    for (const ev of sortedTargets) {
      while (tIdx < timeline.length) {
        const candidate = timeline[tIdx]!;
        const isBefore =
          candidate.created_at < ev.created_at ||
          (candidate.created_at === ev.created_at && candidate.id < ev.id);
        if (!isBefore) break;

        priorEvents.push({
          toolName: candidate.tool_name,
          actionType: candidate.action_type as ActionType,
          target: candidate.target,
          normalizedHash: candidate.normalized_hash,
          decision: candidate.decision as Decision,
          matchedRuleId: candidate.matched_rule_id,
          isError: candidate.is_error === 1,
          createdAt: candidate.created_at,
        });
        sessionSpentUsd += candidate.estimated_cost_usd;
        sessionTotalTokens += candidate.estimated_tokens;
        sessionCallCount += 1;
        if (!isBookkeepingOrMetaTool(candidate.tool_name, candidate.action_type, candidate.target)) {
          sessionOperationalCallCount += 1;
        }
        tIdx += 1;
      }

      while (aIdx < alerts.length && alerts[aIdx]!.created_at <= ev.created_at) {
        pendingAlerts.push(alerts[aIdx]!);
        aIdx += 1;
      }
      if (pendingAlerts.length > 0) {
        const remaining: AlertRecord[] = [];
        for (const alert of pendingAlerts) {
          if (isAlertBeforeEvent(alert, ev)) {
            if (alert.type === 'budget_warn' || alert.type === 'budget_exceeded') {
              sessionAlreadyWarned = true;
            }
            if (
              effectiveTurnLimit &&
              alert.type === 'turn_limit_warn' &&
              hasTurnWarnBeforeLimit(alert, effectiveTurnLimit)
            ) {
              sessionTurnAlreadyWarned = true;
            }
          } else {
            remaining.push(alert);
          }
        }
        pendingAlerts.length = 0;
        pendingAlerts.push(...remaining);
      }

      const startSlice = Math.max(0, priorEvents.length - recentLimit);
      const recentEvents = priorEvents.slice(startSlice).reverse();

      prefixContextByEventId.set(ev.id, {
        recentEvents,
        sessionSpentUsd,
        sessionTotalTokens,
        sessionCallCount,
        sessionOperationalCallCount,
        sessionAlreadyWarned,
        sessionTurnAlreadyWarned,
      });
    }
  }

  const changes: ReplayChange[] = [];
  let newlyBlocked = 0;
  let newlyWarned = 0;
  let newlyAllowed = 0;

  for (const ev of preEvents) {
    const sess = getCachedSession(ev.session_id);
    const eventCwd = hasExplicitCwd
      ? fallbackCwd
      : sess?.workspace_path && sess.workspace_path.trim()
        ? sess.workspace_path
        : fallbackCwd;
    const eventAgent = (sess?.agent as AgentType | undefined) || 'generic';
    const isSubagent = Boolean(
      sess?.is_subagent ||
        sess?.parent_session_id ||
        (sess?.title ?? '').trim().startsWith('↳'),
    );
    const sessionWorkspacePaths = hasExplicitCwd
      ? undefined
      : resolveReplayWorkspacePaths(sess, eventCwd, ev.session_id);

    const normalized: NormalizedHookEvent = {
      agent: eventAgent,
      phase: 'pre',
      sessionId: ev.session_id,
      isSubagent: isSubagent || undefined,
      parentSessionId: sess?.parent_session_id ?? undefined,
      toolName: ev.tool_name,
      actionType: ev.action_type as ActionType,
      target: ev.target,
      cwd: eventCwd,
      rawInputChars: ev.target.length,
      rawOutputChars: 0,
      isError: ev.is_error === 1,
      timestamp: ev.created_at,
    };

    const prefix = prefixContextByEventId.get(ev.id);
    const evaluated = evaluateHookEvent(normalized, config, {
      recentEvents: prefix?.recentEvents ?? [],
      sessionSpentUsd: prefix?.sessionSpentUsd ?? 0,
      sessionAlreadyWarned: prefix?.sessionAlreadyWarned ?? false,
      sessionCallCount: prefix?.sessionCallCount ?? 0,
      sessionOperationalCallCount: prefix?.sessionOperationalCallCount ?? 0,
      sessionTotalTokens: prefix?.sessionTotalTokens ?? 0,
      sessionTurnAlreadyWarned: prefix?.sessionTurnAlreadyWarned ?? false,
      sessionWorkspacePaths,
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
    changes,
    newlyBlocked,
    newlyWarned,
    newlyAllowed,
  };
}

export async function replayStoredEvents(options: RuleTestOptions): Promise<ReplayTestResult> {
  const hasExplicitCwd = typeof options.cwd === 'string' && options.cwd.trim().length > 0;
  const fallbackCwd = hasExplicitCwd ? options.cwd! : process.cwd();
  const { config, configPath } = await loadConfig(fallbackCwd, options.configPath);
  const limit = options.limit && options.limit > 0 ? options.limit : 200;

  const db = openDatabase(options.dbPath);
  try {
    const repo = new HookGuardRepository(db);
    const events = repo.listToolEvents({
      sessionId: options.sessionId,
      limit,
    });
    const preEvents = events.filter((ev) => ev.phase === 'pre');

    const { changes, newlyBlocked, newlyWarned, newlyAllowed } = evaluateStoredPreEventsReplay(
      repo,
      preEvents,
      config,
      {
        explicitCwd: hasExplicitCwd ? options.cwd : undefined,
        fallbackCwd,
      },
    );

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

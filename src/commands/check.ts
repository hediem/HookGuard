import { performance } from 'node:perf_hooks';
import { detectAdapter } from '../adapters/detect.js';
import { requiresInteractiveApproval, type AgentType } from '../adapters/types.js';
import { getDefaultConfig } from '../config/defaults.js';
import { loadConfig } from '../config/loader.js';
import type { HookGuardConfig } from '../config/schema.js';
import { evaluateContextAdvisor } from '../engine/context-advisor.js';
import { evaluateHookEvent } from '../engine/evaluator.js';
import { computeTargetHash } from '../engine/loop-detector.js';
import {
  parseActiveContextFromJsonl,
  parseSessionTitleFromJsonl,
  resolveEffectiveSessionTranscriptPath,
} from '../engine/usage-ingestor.js';
import { openDatabase } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';
import { lookupAntigravitySessionInfo } from '../utils/antigravity-titles.js';
import { dispatchWebhookNotification } from '../utils/notifier.js';
import {
  extractAntigravityBrainSessionId,
  isGlobalAgentConfigOrHomePath,
  resolveProjectId,
} from '../utils/project.js';
import { readStdinJson } from '../utils/stdin.js';

export interface CheckCommandOptions {
  adapter?: AgentType;
  configPath?: string;
}

export async function runCheckCommand(options: CheckCommandOptions = {}): Promise<void> {
  const startedAt = performance.now();

  let payload: Record<string, unknown>;
  try {
    payload = await readStdinJson();
  } catch (err) {
    // Fail open on malformed stdin so we don't break unrelated agent flows
    const message = err instanceof Error ? err.message : 'Invalid stdin payload';
    process.stderr.write(`[HookGuard] Warning: ${message}\n`);
    process.stdout.write(`${JSON.stringify({ decision: 'allow' })}\n`);
    return;
  }

  if (payload.hookEventName === 'PreInvocation') {
    const { processAdvisePayload } = await import('./advise.js');
    const adviseOut = await processAdvisePayload(payload, options);
    process.stdout.write(`${JSON.stringify(adviseOut)}\n`);
    return;
  }

  const adapter = detectAdapter(payload, options.adapter);
  const event = adapter.parse(payload, 'pre');

  let config: HookGuardConfig;
  try {
    config = (
      await loadConfig(event.cwd, options.configPath, {
        preserveLockedOnConflict: true,
      })
    ).config;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid config';
    process.stderr.write(`[HookGuard] Config error, falling back to defaults: ${message}\n`);
    config = getDefaultConfig();
  }

  const db = openDatabase();
  try {
    const repo = new HookGuardRepository(db);
    const session = repo.getSession(event.sessionId);
    event.transcriptPath = resolveEffectiveSessionTranscriptPath(
      event.transcriptPath,
      session?.transcript_path,
    );
    if (event.agent === 'antigravity' && (!session || !session.title || session.total_calls <= 3)) {
      const agInfo = lookupAntigravitySessionInfo(event.sessionId);
      if (agInfo?.title) {
        event.sessionTitle = agInfo.title;
        event.sessionTitleAuthoritative = true;
      }
      if (agInfo?.isSubagent) {
        event.isSubagent = true;
        event.parentSessionId = agInfo.parentConversationId ?? event.parentSessionId;
      }
    }
    if (!event.sessionTitle && event.transcriptPath && !session?.title) {
      event.sessionTitle = parseSessionTitleFromJsonl(event.transcriptPath);
    }
    const isSubagent = Boolean(
      event.isSubagent ||
        session?.is_subagent ||
        session?.parent_session_id ||
        (event.sessionTitle ?? session?.title ?? '').trim().startsWith('↳'),
    );
    if (isSubagent) {
      event.isSubagent = true;
    }
    const recentLimit = Math.max(
      100,
      config.token_misuse.zero_progress_call_threshold + 20,
      (config.token_misuse.warn_cooldown_calls ?? 15) + 30,
    );
    const recentEvents = repo.getRecentEvents(event.sessionId, recentLimit);

    const sessionWorkspacePathSet = new Set<string>();
    const addProjectRootCandidate = (candidate?: string | null) => {
      if (candidate && candidate.trim() && !isGlobalAgentConfigOrHomePath(candidate)) {
        sessionWorkspacePathSet.add(candidate.trim());
      }
    };
    addProjectRootCandidate(session?.workspace_path);
    addProjectRootCandidate(session?.project_id);

    const brainParentId = extractAntigravityBrainSessionId(event.cwd);
    const parentIdsToLookup = new Set<string>();
    if (brainParentId && brainParentId !== event.sessionId) {
      parentIdsToLookup.add(brainParentId);
    }
    const explicitParentId = event.parentSessionId ?? session?.parent_session_id ?? undefined;
    if (explicitParentId && explicitParentId !== event.sessionId) {
      parentIdsToLookup.add(explicitParentId);
    }
    for (const pid of parentIdsToLookup) {
      const parentSess = repo.getSession(pid);
      addProjectRootCandidate(parentSess?.workspace_path);
      addProjectRootCandidate(parentSess?.project_id);
    }
    const sessionWorkspacePaths =
      sessionWorkspacePathSet.size > 0 ? Array.from(sessionWorkspacePathSet) : undefined;

    const activeInFlightCommands =
      config.concurrency_guard.enabled && event.actionType === 'shell'
        ? repo.getActiveInFlightCommands(
            event.timestamp - config.concurrency_guard.stale_after_seconds * 1000,
            event.sessionId,
          )
        : [];

    const extraCalls = session?.extra_calls ?? 0;
    const extraBudgetUsd = session?.extra_budget_usd ?? 0;

    let dailySpentUsd = 0;
    let dailyExtraUsd = 0;
    let dailyAlreadyWarned = false;
    if (config.budget.daily_limit_usd) {
      const nowDate = new Date(event.timestamp);
      const startOfDayMs = new Date(
        nowDate.getFullYear(),
        nowDate.getMonth(),
        nowDate.getDate(),
      ).getTime();
      dailySpentUsd = repo.getDailySpendUsd(startOfDayMs);
      dailyExtraUsd = repo.getDailyExtraBudgetUsd(startOfDayMs);
      dailyAlreadyWarned = repo.hasDailyAlertSince('daily_budget_warn', startOfDayMs);
    }

    let projectSpentUsd = 0;
    let projectExtraUsd = 0;
    let projectAlreadyWarned = false;
    if (config.budget.project_limit_usd) {
      const projKey = resolveProjectId(event.cwd) || event.cwd;
      projectSpentUsd = repo.getProjectSpendUsd(projKey);
      projectExtraUsd = repo.getProjectExtraBudgetUsd(projKey);
      projectAlreadyWarned = repo.hasProjectAlert(projKey, 'project_budget_warn');
    }

    const effectiveConfig =
      extraCalls > 0 || extraBudgetUsd > 0 || dailyExtraUsd > 0 || projectExtraUsd > 0
        ? {
            ...config,
            budget: {
              ...config.budget,
              session_limit_usd: config.budget.session_limit_usd + extraBudgetUsd,
              daily_limit_usd: config.budget.daily_limit_usd
                ? config.budget.daily_limit_usd + dailyExtraUsd
                : undefined,
              project_limit_usd: config.budget.project_limit_usd
                ? config.budget.project_limit_usd + projectExtraUsd
                : undefined,
              max_calls_per_session: config.budget.max_calls_per_session
                ? config.budget.max_calls_per_session + extraCalls
                : undefined,
            },
          }
        : config;

    const effectiveTurnLimit = effectiveConfig.budget.max_calls_per_session;
    const warnTurnThreshold = effectiveTurnLimit
      ? Math.floor((effectiveTurnLimit * effectiveConfig.budget.warn_calls_at_percent) / 100)
      : 0;
    const nearTurnThreshold = Boolean(
      effectiveTurnLimit && session && session.total_calls + 1 >= warnTurnThreshold,
    );
    const sessionTurnAlreadyWarned = nearTurnThreshold
      ? repo.hasTurnWarnForLimit(event.sessionId, effectiveTurnLimit!)
      : false;
    // Since operational calls <= total_calls always, only scan tool_events once total_calls nears the warn threshold
    const sessionOperationalCallCount = nearTurnThreshold
      ? repo.getOperationalCallCount(event.sessionId)
      : (session?.total_calls ?? 0);

    const sessionTotalTokens = session
      ? session.estimated_input_tokens +
        session.estimated_cached_tokens +
        session.estimated_output_tokens
      : 0;

    let result = evaluateHookEvent(event, effectiveConfig, {
      recentEvents,
      sessionSpentUsd: session?.estimated_cost_usd ?? 0,
      sessionAlreadyWarned:
        session?.status === 'budget_warned' || session?.status === 'budget_exceeded',
      sessionCallCount: session?.total_calls ?? 0,
      sessionOperationalCallCount,
      sessionTotalTokens,
      sessionTurnAlreadyWarned,
      dailySpentUsd,
      dailyAlreadyWarned,
      projectSpentUsd,
      projectAlreadyWarned,
      activeInFlightCommands,
      sessionWorkspacePaths,
    });

    if (result.decision === 'block' || result.decision === 'warn') {
      const grant = repo.consumeAllowOnceGrant(event.actionType, event.target, event.timestamp);
      if (grant) {
        result = {
          ...result,
          decision: 'allow',
          reason: undefined,
          matchedRuleId: 'allow-once-lease',
          alerts: [],
        };
      } else {
        dispatchWebhookNotification(event, result, config.notifications);
      }
    }

    const normalizedHash = computeTargetHash(event.actionType, event.target);
    // Antigravity delivers /compact advisories via PreInvocation (hookguard advise) and tracks
    // active context in PostToolUse (hookguard log), so skip redundant tail reads on PreToolUse.
    const shouldEvalContextInPre =
      effectiveConfig.context_advisor.enabled && event.agent !== 'antigravity';
    const contextSnapshot =
      shouldEvalContextInPre && event.transcriptPath
        ? parseActiveContextFromJsonl(event.transcriptPath)
        : undefined;
    const ctxEval = shouldEvalContextInPre
      ? evaluateContextAdvisor({
          config: effectiveConfig.context_advisor,
          snapshot: contextSnapshot,
          previousActiveTokens: session?.active_context_tokens ?? 0,
          previousCompactCount: session?.compact_count ?? 0,
          previousLastWarnTokens: session?.last_compact_warn_tokens ?? 0,
          previousCompactMarker: session?.last_compact_marker ?? null,
          fallbackStepTokens: result.estimatedInputTokens + result.estimatedOutputTokens,
          projectedCallCount: (session?.total_calls ?? 0) + 1,
          canEmitAdvisory:
            result.decision === 'allow' ||
            (result.decision === 'warn' && !requiresInteractiveApproval(result)),
          isSubagent,
        })
      : undefined;

    if (ctxEval?.shouldAdvise && ctxEval.alert) {
      result = {
        ...result,
        alerts: [...result.alerts, ctxEval.alert],
      };
    }

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    repo.recordPreToolEvent(
      event,
      result,
      normalizedHash,
      effectiveConfig.budget.session_limit_usd,
      latencyMs,
      ctxEval
        ? {
            activeContextTokens: ctxEval.activeContextTokens,
            compactCount: ctxEval.compactCount,
            lastCompactWarnTokens: ctxEval.lastCompactWarnTokens,
            lastCompactMarker: ctxEval.lastCompactMarker,
          }
        : undefined,
    );

    const response = adapter.formatPreToolResponse(result, ctxEval?.advisoryMessage);
    process.stdout.write(`${JSON.stringify(response)}\n`);
  } finally {
    db.close();
  }
}

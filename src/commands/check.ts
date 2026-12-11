import { performance } from 'node:perf_hooks';
import { detectAdapter } from '../adapters/detect.js';
import type { AgentType } from '../adapters/types.js';
import { getDefaultConfig } from '../config/defaults.js';
import { loadConfig } from '../config/loader.js';
import { evaluateHookEvent } from '../engine/evaluator.js';
import { computeTargetHash } from '../engine/loop-detector.js';
import { parseSessionTitleFromJsonl } from '../engine/usage-ingestor.js';
import { openDatabase } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';
import { lookupAntigravityConversationTitle } from '../utils/antigravity-titles.js';
import { dispatchWebhookNotification } from '../utils/notifier.js';
import { resolveProjectId } from '../utils/project.js';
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

  const adapter = detectAdapter(payload, options.adapter);
  const event = adapter.parse(payload, 'pre');

  let config = getDefaultConfig();
  try {
    config = loadConfig(event.cwd, options.configPath, {
      preserveLockedOnConflict: true,
    }).config;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid config';
    process.stderr.write(`[HookGuard] Config error, falling back to defaults: ${message}\n`);
  }

  const db = openDatabase();
  try {
    const repo = new HookGuardRepository(db);
    const session = repo.getSession(event.sessionId);
    if (event.agent === 'antigravity') {
      const officialTitle = lookupAntigravityConversationTitle(event.sessionId);
      if (officialTitle) {
        event.sessionTitle = officialTitle;
        event.sessionTitleAuthoritative = true;
      }
    }
    if (!event.sessionTitle && event.transcriptPath && !session?.title) {
      event.sessionTitle = parseSessionTitleFromJsonl(event.transcriptPath);
    }
    const recentLimit = Math.max(100, (config.token_misuse.warn_cooldown_calls ?? 15) + 30);
    const recentEvents = repo.getRecentEvents(event.sessionId, recentLimit);

    const activeInFlightCommands =
      config.concurrency_guard.enabled && event.actionType === 'shell'
        ? repo.getActiveInFlightCommands(
            event.timestamp - config.concurrency_guard.stale_after_seconds * 1000,
            event.sessionId,
          )
        : [];

    const extraCalls = session?.extra_calls ?? 0;
    const extraBudgetUsd = session?.extra_budget_usd ?? 0;
    const effectiveConfig =
      extraCalls > 0 || extraBudgetUsd > 0
        ? {
            ...config,
            budget: {
              ...config.budget,
              session_limit_usd: config.budget.session_limit_usd + extraBudgetUsd,
              max_calls_per_session: config.budget.max_calls_per_session
                ? config.budget.max_calls_per_session + extraCalls
                : undefined,
            },
          }
        : config;

    const sessionTurnAlreadyWarned =
      effectiveConfig.budget.max_calls_per_session && session
        ? repo.hasTurnWarnForLimit(event.sessionId, effectiveConfig.budget.max_calls_per_session)
        : false;
    const sessionOperationalCallCount =
      effectiveConfig.budget.max_calls_per_session && session
        ? repo.getOperationalCallCount(event.sessionId)
        : (session?.total_calls ?? 0);

    const sessionTotalTokens = session
      ? session.estimated_input_tokens +
        session.estimated_cached_tokens +
        session.estimated_output_tokens
      : 0;

    let dailySpentUsd = 0;
    let dailyAlreadyWarned = false;
    if (effectiveConfig.budget.daily_limit_usd) {
      const nowDate = new Date(event.timestamp);
      const startOfDayMs = new Date(
        nowDate.getFullYear(),
        nowDate.getMonth(),
        nowDate.getDate(),
      ).getTime();
      dailySpentUsd = repo.getDailySpendUsd(startOfDayMs);
      dailyAlreadyWarned = repo.hasDailyAlertSince('daily_budget_warn', startOfDayMs);
    }

    let projectSpentUsd = 0;
    let projectAlreadyWarned = false;
    if (effectiveConfig.budget.project_limit_usd) {
      const projKey = resolveProjectId(event.cwd) || event.cwd;
      projectSpentUsd = repo.getProjectSpendUsd(projKey);
      projectAlreadyWarned = repo.hasProjectAlert(projKey, 'project_budget_warn');
    }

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
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    repo.recordPreToolEvent(
      event,
      result,
      normalizedHash,
      effectiveConfig.budget.session_limit_usd,
      latencyMs,
    );

    const response = adapter.formatPreToolResponse(result);
    process.stdout.write(`${JSON.stringify(response)}\n`);
  } finally {
    db.close();
  }
}

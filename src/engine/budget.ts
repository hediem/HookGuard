import type { EvaluationAlert, NormalizedHookEvent } from '../adapters/types.js';
import type { BudgetConfig } from '../config/schema.js';

export interface TokenCostEstimate {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface BudgetCheckResult {
  status: 'ok' | 'warn' | 'exceeded';
  decision?: 'block' | 'warn';
  reason?: string;
  alert?: EvaluationAlert;
  utilizationPercent: number;
}

const SAFE_PAUSE_HINT =
  ' Safe Pause: wrap up cleanly without discarding uncommitted changes, summarize current status for the user, and stop.';

export function estimateEventCost(
  event: NormalizedHookEvent,
  config: BudgetConfig,
  sessionCallCount = 0,
): TokenCostEstimate {
  const {
    chars_per_token: charsPerToken,
    base_step_input_tokens: baseStepInput,
    default_input_cost_per_1m: inputRate,
    default_output_cost_per_1m: outputRate,
    cached_input_cost_per_1m: cachedInputRate,
    cached_context_growth_per_call: cachedGrowthPerCall,
  } = config.estimation;

  const inputCharsTokens = Math.ceil(event.rawInputChars / charsPerToken);
  const outputCharsTokens = Math.ceil(event.rawOutputChars / charsPerToken);

  // Pre-tool call incurs base context step tokens + serialized tool args
  // Plus optional growing cached context per prior turn in the session
  // Post-tool call only adds tool output tokens
  const inputTokens = event.phase === 'pre' ? baseStepInput + inputCharsTokens : 0;
  const cachedInputTokens =
    event.phase === 'pre' && sessionCallCount > 0 && cachedGrowthPerCall > 0
      ? Math.round(sessionCallCount * cachedGrowthPerCall)
      : 0;
  const outputTokens = event.phase === 'pre' ? Math.ceil(inputCharsTokens * 0.5) : outputCharsTokens;

  const costUsd =
    (inputTokens / 1_000_000) * inputRate +
    (cachedInputTokens / 1_000_000) * cachedInputRate +
    (outputTokens / 1_000_000) * outputRate;

  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    costUsd: Number(costUsd.toFixed(6)),
  };
}

export function evaluateBudget(
  currentSessionCostUsd: number,
  projectedStepCostUsd: number,
  config: BudgetConfig,
  alreadyWarned: boolean,
): BudgetCheckResult {
  const totalProjected = currentSessionCostUsd + projectedStepCostUsd;
  const utilizationPercent =
    config.session_limit_usd > 0
      ? Number(((totalProjected / config.session_limit_usd) * 100).toFixed(1))
      : 0;

  if (!config.enabled) {
    return { status: 'ok', utilizationPercent };
  }

  if (utilizationPercent >= config.block_at_percent) {
    const baseReason = `Session budget exceeded: $${totalProjected.toFixed(4)} / $${config.session_limit_usd.toFixed(2)} (${utilizationPercent}%).`;
    const reason = config.safe_pause_guidance ? `${baseReason}${SAFE_PAUSE_HINT}` : baseReason;
    return {
      status: 'exceeded',
      decision: config.on_exceed,
      reason,
      utilizationPercent,
      alert: {
        type: 'budget_exceeded',
        severity: config.on_exceed === 'block' ? 'critical' : 'warn',
        ruleId: 'budget-limit-exceeded',
        title: 'Session budget exceeded',
        message: reason,
        metadata: {
          spentUsd: totalProjected,
          limitUsd: config.session_limit_usd,
          utilizationPercent,
        },
      },
    };
  }

  if (utilizationPercent >= config.warn_at_percent) {
    const reason = `Session budget warning: $${totalProjected.toFixed(4)} / $${config.session_limit_usd.toFixed(2)} (${utilizationPercent}%).`;
    return {
      status: 'warn',
      decision: alreadyWarned ? undefined : 'warn',
      reason: alreadyWarned ? undefined : reason,
      utilizationPercent,
      alert: alreadyWarned
        ? undefined
        : {
            type: 'budget_warn',
            severity: 'warn',
            ruleId: 'budget-threshold-warning',
            title: 'Session budget threshold reached',
            message: reason,
            metadata: {
              spentUsd: totalProjected,
              limitUsd: config.session_limit_usd,
              utilizationPercent,
            },
          },
    };
  }

  return { status: 'ok', utilizationPercent };
}

export function evaluateTurnBudget(
  currentCallCount: number,
  config: BudgetConfig,
  alreadyWarned: boolean,
): BudgetCheckResult {
  const limit = config.max_calls_per_session;
  if (!config.enabled || !limit || limit <= 0) {
    return { status: 'ok', utilizationPercent: 0 };
  }

  const projectedCalls = currentCallCount + 1;
  const utilizationPercent = Number(((projectedCalls / limit) * 100).toFixed(1));

  if (projectedCalls > limit) {
    const baseReason = `Session turn/call limit exceeded: ${projectedCalls} / ${limit} tool calls (${utilizationPercent}%).`;
    const reason = config.safe_pause_guidance ? `${baseReason}${SAFE_PAUSE_HINT}` : baseReason;
    return {
      status: 'exceeded',
      decision: config.on_exceed,
      reason,
      utilizationPercent,
      alert: {
        type: 'turn_limit_exceeded',
        severity: config.on_exceed === 'block' ? 'critical' : 'warn',
        ruleId: 'budget-turn-limit-exceeded',
        title: 'Session turn limit exceeded',
        message: reason,
        metadata: {
          calls: projectedCalls,
          maxCalls: limit,
          utilizationPercent,
        },
      },
    };
  }

  if (utilizationPercent >= config.warn_calls_at_percent) {
    const reason = `Session turn/call warning: ${projectedCalls} / ${limit} tool calls (${utilizationPercent}%). Batch remaining operations to reduce cached-input cost.`;
    return {
      status: 'warn',
      decision: alreadyWarned ? undefined : 'warn',
      reason: alreadyWarned ? undefined : reason,
      utilizationPercent,
      alert: alreadyWarned
        ? undefined
        : {
            type: 'turn_limit_warn',
            severity: 'warn',
            ruleId: 'budget-turn-limit-warning',
            title: 'Session turn limit warning',
            message: reason,
            metadata: {
              calls: projectedCalls,
              maxCalls: limit,
              utilizationPercent,
            },
          },
    };
  }

  return { status: 'ok', utilizationPercent };
}

export function evaluateScopedBudget(options: {
  scope: 'daily' | 'project';
  currentSpentUsd: number;
  projectedStepCostUsd: number;
  limitUsd?: number;
  config: BudgetConfig;
  alreadyWarned: boolean;
}): BudgetCheckResult {
  const { scope, currentSpentUsd, projectedStepCostUsd, limitUsd, config, alreadyWarned } = options;
  if (!config.enabled || !limitUsd || limitUsd <= 0) {
    return { status: 'ok', utilizationPercent: 0 };
  }

  const totalProjected = currentSpentUsd + projectedStepCostUsd;
  const utilizationPercent = Number(((totalProjected / limitUsd) * 100).toFixed(1));
  const label = scope === 'daily' ? 'Daily' : 'Project';

  if (utilizationPercent >= config.block_at_percent) {
    const baseReason = `${label} budget exceeded: $${totalProjected.toFixed(4)} / $${limitUsd.toFixed(2)} (${utilizationPercent}%).`;
    const reason = config.safe_pause_guidance ? `${baseReason}${SAFE_PAUSE_HINT}` : baseReason;
    return {
      status: 'exceeded',
      decision: config.on_exceed,
      reason,
      utilizationPercent,
      alert: {
        type: scope === 'daily' ? 'daily_budget_exceeded' : 'project_budget_exceeded',
        severity: config.on_exceed === 'block' ? 'critical' : 'warn',
        ruleId: scope === 'daily' ? 'budget-daily-limit-exceeded' : 'budget-project-limit-exceeded',
        title: `${label} budget exceeded`,
        message: reason,
        metadata: {
          scope,
          spentUsd: totalProjected,
          limitUsd,
          utilizationPercent,
        },
      },
    };
  }

  if (utilizationPercent >= config.warn_at_percent) {
    const reason = `${label} budget warning: $${totalProjected.toFixed(4)} / $${limitUsd.toFixed(2)} (${utilizationPercent}%).`;
    return {
      status: 'warn',
      decision: alreadyWarned ? undefined : 'warn',
      reason: alreadyWarned ? undefined : reason,
      utilizationPercent,
      alert: alreadyWarned
        ? undefined
        : {
            type: scope === 'daily' ? 'daily_budget_warn' : 'project_budget_warn',
            severity: 'warn',
            ruleId:
              scope === 'daily'
                ? 'budget-daily-threshold-warning'
                : 'budget-project-threshold-warning',
            title: `${label} budget threshold reached`,
            message: reason,
            metadata: {
              scope,
              spentUsd: totalProjected,
              limitUsd,
              utilizationPercent,
            },
          },
    };
  }

  return { status: 'ok', utilizationPercent };
}

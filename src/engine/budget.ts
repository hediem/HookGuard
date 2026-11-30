import type { EvaluationAlert, NormalizedHookEvent } from '../adapters/types.js';
import type { BudgetConfig } from '../config/schema.js';

export interface TokenCostEstimate {
  inputTokens: number;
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

export function estimateEventCost(
  event: NormalizedHookEvent,
  config: BudgetConfig,
): TokenCostEstimate {
  const {
    chars_per_token: charsPerToken,
    base_step_input_tokens: baseStepInput,
    default_input_cost_per_1m: inputRate,
    default_output_cost_per_1m: outputRate,
  } = config.estimation;

  const inputCharsTokens = Math.ceil(event.rawInputChars / charsPerToken);
  const outputCharsTokens = Math.ceil(event.rawOutputChars / charsPerToken);

  // Pre-tool call incurs base context step tokens + serialized tool args
  // Post-tool call only adds tool output tokens
  const inputTokens = event.phase === 'pre' ? baseStepInput + inputCharsTokens : 0;
  const outputTokens = event.phase === 'pre' ? Math.ceil(inputCharsTokens * 0.5) : outputCharsTokens;

  const costUsd =
    (inputTokens / 1_000_000) * inputRate + (outputTokens / 1_000_000) * outputRate;

  return {
    inputTokens,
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
    const reason = `Session budget exceeded: $${totalProjected.toFixed(4)} / $${config.session_limit_usd.toFixed(2)} (${utilizationPercent}%).`;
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

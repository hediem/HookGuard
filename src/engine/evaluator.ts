import type { Decision, EvaluationAlert, EvaluationResult, NormalizedHookEvent } from '../adapters/types.js';
import { resolveEffectiveRules } from '../config/defaults.js';
import type { HookGuardConfig } from '../config/schema.js';
import { estimateEventCost, evaluateBudget } from './budget.js';
import { evaluateLoopDetection, type HistoricalToolEvent } from './loop-detector.js';
import { evaluateSecurityRules } from './rules.js';

export interface EvaluationContext {
  recentEvents: HistoricalToolEvent[];
  sessionSpentUsd: number;
  sessionAlreadyWarned: boolean;
}

const DECISION_RANK: Record<Decision, number> = {
  allow: 0,
  warn: 1,
  block: 2,
};

export function evaluateHookEvent(
  event: NormalizedHookEvent,
  config: HookGuardConfig,
  context: EvaluationContext,
): EvaluationResult {
  const estimate = estimateEventCost(event, config.budget);
  const alerts: EvaluationAlert[] = [];

  let decision: Decision = 'allow';
  let reason: string | undefined;
  let matchedRuleId: string | undefined;

  const applyCandidate = (
    nextDecision: Decision,
    nextReason: string,
    ruleId?: string,
  ) => {
    if (DECISION_RANK[nextDecision] > DECISION_RANK[decision]) {
      decision = nextDecision;
      reason = nextReason;
      matchedRuleId = ruleId;
    }
  };

  // 1. Security rules
  const effectiveRules = resolveEffectiveRules(config);
  const ruleMatch = evaluateSecurityRules(event, effectiveRules);
  if (ruleMatch.matched && ruleMatch.rule) {
    const rule = ruleMatch.rule;
    if (rule.action === 'allow') {
      // Explicit allow rule short-circuits security checks
    } else {
      alerts.push({
        type: rule.action === 'block' ? 'security_block' : 'security_warn',
        severity: rule.action === 'block' ? 'critical' : 'warn',
        ruleId: rule.id,
        title: rule.description ?? rule.id,
        message: rule.message,
        metadata: { target: event.target, actionType: event.actionType },
      });
      applyCandidate(rule.action, rule.message, rule.id);
    }
  }

  // 2. Loop & thrashing detection
  const loopResult = evaluateLoopDetection(event, context.recentEvents, config.loop_detection);
  if (loopResult.triggered && loopResult.decision && loopResult.reason) {
    if (loopResult.alert) alerts.push(loopResult.alert);
    applyCandidate(loopResult.decision, loopResult.reason, loopResult.alert?.ruleId);
  }

  // 3. Session budget check
  const budgetResult = evaluateBudget(
    context.sessionSpentUsd,
    estimate.costUsd,
    config.budget,
    context.sessionAlreadyWarned,
  );
  if (budgetResult.alert) {
    alerts.push(budgetResult.alert);
  }
  if (budgetResult.decision && budgetResult.reason) {
    applyCandidate(budgetResult.decision, budgetResult.reason, budgetResult.alert?.ruleId);
  }

  // Audit mode logs alerts without blocking/prompting
  if (config.mode === 'audit' && decision !== 'allow') {
    decision = 'allow';
    reason = undefined;
  }

  return {
    decision,
    reason,
    matchedRuleId,
    alerts,
    estimatedInputTokens: estimate.inputTokens,
    estimatedOutputTokens: estimate.outputTokens,
    estimatedCostUsd: estimate.costUsd,
  };
}

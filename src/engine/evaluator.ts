import {
  isBookkeepingOrMetaTool,
  type Decision,
  type EvaluationAlert,
  type EvaluationResult,
  type NormalizedHookEvent,
} from '../adapters/types.js';
import { resolveEffectiveRules } from '../config/defaults.js';
import type { HookGuardConfig } from '../config/schema.js';
import { evaluateBloatDetection } from './bloat-detector.js';
import {
  estimateEventCost,
  evaluateBudget,
  evaluateScopedBudget,
  evaluateTurnBudget,
} from './budget.js';
import { type ActiveInFlightCommand, evaluateConcurrencyGuard } from './concurrency.js';
import { evaluateLoopDetection, type HistoricalToolEvent } from './loop-detector.js';
import { evaluateSecurityRules } from './rules.js';
import { evaluateSecretDlp } from './secret-dlp.js';
import { evaluateTokenMisuse } from './token-misuse.js';
import { evaluateWorkspaceJail } from './workspace-jail.js';

export interface EvaluationContext {
  recentEvents: HistoricalToolEvent[];
  sessionSpentUsd: number;
  sessionAlreadyWarned: boolean;
  sessionCallCount?: number;
  sessionOperationalCallCount?: number;
  sessionTotalTokens?: number;
  sessionTurnAlreadyWarned?: boolean;
  dailySpentUsd?: number;
  dailyAlreadyWarned?: boolean;
  projectSpentUsd?: number;
  projectAlreadyWarned?: boolean;
  activeInFlightCommands?: ActiveInFlightCommand[];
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
  const sessionCallCount = context.sessionCallCount ?? 0;
  const estimate = estimateEventCost(event, config.budget, sessionCallCount);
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

  // 2. Optional Workspace Jail boundary enforcement
  const jailResult = evaluateWorkspaceJail(event, config.workspace_jail);
  if (jailResult.triggered && jailResult.decision && jailResult.reason) {
    if (jailResult.alert) alerts.push(jailResult.alert);
    applyCandidate(jailResult.decision, jailResult.reason, jailResult.alert?.ruleId);
  }

  // 3. Secret / PII DLP scanner on file_write content, shell arguments, and MCP payloads
  const dlpResult = evaluateSecretDlp(event, config.secret_dlp);
  if (dlpResult.triggered && dlpResult.decision && dlpResult.reason) {
    if (dlpResult.alert) alerts.push(dlpResult.alert);
    applyCandidate(dlpResult.decision, dlpResult.reason, dlpResult.alert?.ruleId);
  }

  // 3. Loop & thrashing detection
  const loopResult = evaluateLoopDetection(event, context.recentEvents, config.loop_detection);
  if (loopResult.triggered && loopResult.decision && loopResult.reason) {
    if (loopResult.alert) alerts.push(loopResult.alert);
    applyCandidate(loopResult.decision, loopResult.reason, loopResult.alert?.ruleId);
  }

  // 3. Anti-bloat / bureaucracy detection
  const bloatResult = evaluateBloatDetection(event, context.recentEvents, config.bloat_detection);
  if (bloatResult.triggered && bloatResult.decision && bloatResult.reason) {
    if (bloatResult.alert) alerts.push(bloatResult.alert);
    applyCandidate(bloatResult.decision, bloatResult.reason, bloatResult.alert?.ruleId);
  }

  // 5. Token spike & progress-aware behavioral misuse detection
  const misuseResult = evaluateTokenMisuse(
    event,
    estimate,
    context.recentEvents,
    context.sessionTotalTokens ?? 0,
    config.token_misuse,
  );
  if (misuseResult.triggered) {
    for (const alert of misuseResult.alerts) {
      alerts.push(alert);
    }
    if (misuseResult.decision && misuseResult.reason) {
      applyCandidate(
        misuseResult.decision,
        misuseResult.reason,
        misuseResult.alerts[misuseResult.alerts.length - 1]?.ruleId,
      );
    }
  }

  // 6. Heavy-command concurrency guard (cross-lane)
  const concurrencyResult = evaluateConcurrencyGuard(
    event,
    context.activeInFlightCommands ?? [],
    config.concurrency_guard,
  );
  if (concurrencyResult.triggered && concurrencyResult.decision && concurrencyResult.reason) {
    if (concurrencyResult.alert) alerts.push(concurrencyResult.alert);
    applyCandidate(
      concurrencyResult.decision,
      concurrencyResult.reason,
      concurrencyResult.alert?.ruleId,
    );
  }

  // 5-7. Cost & turn budgets (exclude UI/meta/bookkeeping tools so Safe Pause / status updates stay unblocked)
  if (!isBookkeepingOrMetaTool(event.toolName, event.actionType, event.target)) {
    // 5. Session cost budget check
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

    // 6. Session turn/call count budget check
    const turnCallCount = context.sessionOperationalCallCount ?? sessionCallCount;
    const turnResult = evaluateTurnBudget(
      turnCallCount,
      config.budget,
      context.sessionTurnAlreadyWarned ?? false,
    );
    if (turnResult.alert) {
      alerts.push(turnResult.alert);
    }
    if (turnResult.decision && turnResult.reason) {
      applyCandidate(turnResult.decision, turnResult.reason, turnResult.alert?.ruleId);
    }

    // 7. Daily & Project aggregate budget caps
    if (config.budget.daily_limit_usd) {
      const dailyResult = evaluateScopedBudget({
        scope: 'daily',
        currentSpentUsd: context.dailySpentUsd ?? 0,
        projectedStepCostUsd: estimate.costUsd,
        limitUsd: config.budget.daily_limit_usd,
        config: config.budget,
        alreadyWarned: context.dailyAlreadyWarned ?? false,
      });
      if (dailyResult.alert) alerts.push(dailyResult.alert);
      if (dailyResult.decision && dailyResult.reason) {
        applyCandidate(dailyResult.decision, dailyResult.reason, dailyResult.alert?.ruleId);
      }
    }

    if (config.budget.project_limit_usd) {
      const projResult = evaluateScopedBudget({
        scope: 'project',
        currentSpentUsd: context.projectSpentUsd ?? 0,
        projectedStepCostUsd: estimate.costUsd,
        limitUsd: config.budget.project_limit_usd,
        config: config.budget,
        alreadyWarned: context.projectAlreadyWarned ?? false,
      });
      if (projResult.alert) alerts.push(projResult.alert);
      if (projResult.decision && projResult.reason) {
        applyCandidate(projResult.decision, projResult.reason, projResult.alert?.ruleId);
      }
    }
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
    estimatedCachedTokens: estimate.cachedInputTokens,
    estimatedOutputTokens: estimate.outputTokens,
    estimatedCostUsd: estimate.costUsd,
  };
}

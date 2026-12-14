import type { EvaluationAlert } from '../adapters/types.js';
import type { ContextAdvisorConfig } from '../config/schema.js';
import type { ActiveContextSnapshot } from './usage-ingestor.js';

export interface ContextAdvisorInput {
  config: ContextAdvisorConfig;
  snapshot?: ActiveContextSnapshot;
  previousActiveTokens?: number;
  previousCompactCount?: number;
  previousLastWarnTokens?: number;
  previousCompactMarker?: string | null;
  fallbackStepTokens?: number;
  projectedCallCount?: number;
  canEmitAdvisory?: boolean;
  isSubagent?: boolean;
}

export interface ContextAdvisorEvaluation {
  activeContextTokens: number;
  compactDetected: boolean;
  compactCount: number;
  lastCompactWarnTokens: number;
  lastCompactMarker: string | null;
  shouldAdvise: boolean;
  isCritical: boolean;
  isSubagent: boolean;
  advisoryMessage?: string;
  alert?: EvaluationAlert;
}

const COMPACT_DROP_MIN_PREV_TOKENS = 10_000;
const COMPACT_DROP_RATIO_THRESHOLD = 0.45;

export function formatCompactTokensK(tokens: number): string {
  const k = Math.max(1, Math.round(tokens / 1000));
  return `${String(k)}K`;
}

export function buildInlineCompactAdvisoryMessage(tokens: number, isCritical = false): string {
  const k = formatCompactTokensK(tokens);
  const level = isCritical ? 'CRITICAL' : 'ADVISORY';
  return `[HookGuard Context Advisor — ${level}] Active context window reached ~${k} tokens. In your user-facing response for this turn (using the user's language), add a brief 1-line note at the very end reminding them that active context reached ~${k} tokens and they can run \`/compact\` to speed up replies.`;
}

export function buildSubagentWrapUpAdvisoryMessage(tokens: number): string {
  const k = formatCompactTokensK(tokens);
  return `[HookGuard] Subagent active context reached ~${k} tokens (subagents cannot run /compact). Wrap up your current findings concisely and return control to the parent agent so it can spawn a fresh subagent if more work remains.`;
}

export function buildAntigravityPreInvocationResponse(
  tokens: number,
  isCritical = false,
): Record<string, unknown> {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: buildInlineCompactAdvisoryMessage(tokens, isCritical),
        },
      },
    ],
  };
}

export function buildAntigravitySubagentWrapUpResponse(tokens: number): Record<string, unknown> {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: buildSubagentWrapUpAdvisoryMessage(tokens),
        },
      },
    ],
  };
}

export function evaluateContextAdvisor(input: ContextAdvisorInput): ContextAdvisorEvaluation {
  const prevActive = Math.max(0, input.previousActiveTokens ?? 0);
  const prevCompactCount = Math.max(0, input.previousCompactCount ?? 0);
  const prevLastWarn = Math.max(0, input.previousLastWarnTokens ?? 0);
  const prevMarker = input.previousCompactMarker ?? null;
  const snapshot = input.snapshot;
  const isSubagent = Boolean(input.isSubagent);

  const hasExactContext = Boolean(snapshot?.hasContextUsage);
  const activeContextTokens = hasExactContext
    ? Math.max(0, snapshot!.activeContextTokens)
    : prevActive + Math.max(0, Math.trunc(input.fallbackStepTokens ?? 0));

  const markerChanged = Boolean(
    snapshot?.latestCompactMarker && snapshot.latestCompactMarker !== prevMarker,
  );
  const significantDrop =
    hasExactContext &&
    prevActive >= COMPACT_DROP_MIN_PREV_TOKENS &&
    (prevActive - activeContextTokens) / prevActive > COMPACT_DROP_RATIO_THRESHOLD;

  const compactDetected = markerChanged || significantDrop;
  const compactCount = compactDetected ? prevCompactCount + 1 : prevCompactCount;
  let lastCompactWarnTokens = compactDetected ? 0 : prevLastWarn;
  const lastCompactMarker = snapshot?.latestCompactMarker ?? prevMarker;

  const { config } = input;
  const isCritical = activeContextTokens >= config.critical_tokens;
  const tokenThresholdReached = isSubagent
    ? isCritical
    : activeContextTokens >= config.warn_tokens;
  const fallbackCallsReached =
    !isSubagent &&
    !hasExactContext &&
    !compactDetected &&
    (input.projectedCallCount ?? 0) >= config.fallback_warn_calls;

  const thresholdReached = tokenThresholdReached || fallbackCallsReached;
  const effectiveTokensForWarn =
    activeContextTokens > 0
      ? activeContextTokens
      : isSubagent
        ? config.critical_tokens
        : config.warn_tokens;

  const crossedIntoCritical =
    !isSubagent &&
    isCritical &&
    lastCompactWarnTokens > 0 &&
    lastCompactWarnTokens < config.critical_tokens;

  const cooldownSatisfied =
    lastCompactWarnTokens === 0 ||
    crossedIntoCritical ||
    effectiveTokensForWarn - lastCompactWarnTokens >= config.cooldown_tokens;

  const shouldAdvise = Boolean(
    config.enabled &&
      (input.canEmitAdvisory ?? true) &&
      !snapshot?.compactedSinceLastTurn &&
      thresholdReached &&
      cooldownSatisfied,
  );

  if (!shouldAdvise) {
    return {
      activeContextTokens,
      compactDetected,
      compactCount,
      lastCompactWarnTokens,
      lastCompactMarker,
      shouldAdvise: false,
      isCritical,
      isSubagent,
    };
  }

  lastCompactWarnTokens = effectiveTokensForWarn;

  if (isSubagent) {
    return {
      activeContextTokens,
      compactDetected,
      compactCount,
      lastCompactWarnTokens,
      lastCompactMarker,
      shouldAdvise: true,
      isCritical,
      isSubagent: true,
      advisoryMessage: buildSubagentWrapUpAdvisoryMessage(effectiveTokensForWarn),
    };
  }

  const advisoryMessage = buildInlineCompactAdvisoryMessage(effectiveTokensForWarn, isCritical);
  const kLabel = formatCompactTokensK(effectiveTokensForWarn);
  const thresholdLabel = formatCompactTokensK(
    isCritical ? config.critical_tokens : config.warn_tokens,
  );

  const alert: EvaluationAlert = {
    type: 'compact_recommended',
    severity: isCritical ? 'critical' : 'warn',
    ruleId: isCritical ? 'context-compact-critical' : 'context-compact-warn',
    title: isCritical
      ? 'Critical active context — run /compact'
      : 'Heavy active context — /compact recommended',
    message: `Active context window reached ~${kLabel} tokens (threshold: ${thresholdLabel}). Run /compact to compress context and speed up agent replies.`,
    metadata: {
      activeContextTokens: effectiveTokensForWarn,
      warnTokens: config.warn_tokens,
      criticalTokens: config.critical_tokens,
      compactCount,
    },
  };

  return {
    activeContextTokens,
    compactDetected,
    compactCount,
    lastCompactWarnTokens,
    lastCompactMarker,
    shouldAdvise: true,
    isCritical,
    isSubagent: false,
    advisoryMessage,
    alert,
  };
}

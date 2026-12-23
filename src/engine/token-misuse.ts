import {
  isBookkeepingOrMetaTool,
  type EvaluationAlert,
  type NormalizedHookEvent,
} from '../adapters/types.js';
import type { TokenMisuseConfig } from '../config/schema.js';
import type { TokenCostEstimate } from './budget.js';
import type { HistoricalToolEvent } from './loop-detector.js';

export interface TokenMisuseCheckResult {
  triggered: boolean;
  decision?: 'block' | 'warn';
  reason?: string;
  alerts: EvaluationAlert[];
}

function isDocumentationFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const basename = normalized.split('/').pop() ?? normalized;
  return (
    basename.endsWith('.md') ||
    basename.endsWith('.mdx') ||
    basename.endsWith('.txt') ||
    basename.endsWith('.rst') ||
    basename.endsWith('.adoc')
  );
}

const MUTATING_MCP_TOOL_RE =
  /^(?:create|update|edit|delete|remove|send|post|put|patch|add|set|move|complete|reopen|restore|submit|publish|deploy|merge|close|assign|write)(?:$|[_-]|[A-Z])/;
const MUTATING_MCP_TOOL_UPPER_RE =
  /^(?:create|update|edit|delete|remove|send|post|put|patch|add|set|move|complete|reopen|restore|submit|publish|deploy|merge|close|assign|write)(?:$|[_-])/;

function isMutatingMcpTool(target: string): boolean {
  const cleaned = target.trim();
  if (!cleaned) return false;
  const slashIdx = cleaned.lastIndexOf('/');
  const toolPart = (slashIdx >= 0 ? cleaned.slice(slashIdx + 1) : cleaned).trim();
  if (!toolPart) return false;
  if (MUTATING_MCP_TOOL_RE.test(toolPart)) return true;
  if (/^[A-Z0-9_-]+$/.test(toolPart)) {
    return MUTATING_MCP_TOOL_UPPER_RE.test(toolPart.toLowerCase());
  }
  return false;
}

export function isProductiveProgress(actionType: string, target: string): boolean {
  if (!target) return false;
  if (actionType === 'file_write') {
    return !isDocumentationFile(target);
  }
  if (actionType === 'mcp') {
    return isMutatingMcpTool(target);
  }
  return false;
}

export function isProductiveCodeWrite(actionType: string, target: string): boolean {
  if (actionType !== 'file_write' || !target) return false;
  return !isDocumentationFile(target);
}

/**
 * Synchronous (<0.1ms) behavioral token-waste detector:
 * 1. Single-Step Token Spike: flags oversized single-turn tool payloads/outputs that flood context.
 * 2. Zero-Progress Token Burn: flags sessions burning high token volume across many consecutive calls
 *    with zero productive source-code edits — without penalizing heavy users doing real coding work.
 */
export function evaluateTokenMisuse(
  event: NormalizedHookEvent,
  estimate: TokenCostEstimate,
  recentEvents: HistoricalToolEvent[],
  sessionTotalTokens: number,
  config: TokenMisuseConfig,
): TokenMisuseCheckResult {
  if (!config.enabled) {
    return { triggered: false, alerts: [] };
  }

  const alerts: EvaluationAlert[] = [];
  let decision: 'block' | 'warn' | undefined;
  let reason: string | undefined;

  const promoteDecision = (next: 'block' | 'warn', nextReason: string) => {
    if (!decision || (decision === 'warn' && next === 'block')) {
      decision = next;
      reason = nextReason;
    }
  };

  // 1. Single-turn token spike check (works for both PreToolUse inputs and PostToolUse outputs)
  const stepTokens = estimate.inputTokens + estimate.outputTokens;
  if (stepTokens >= config.max_step_tokens) {
    const spikeReason = `Token spike detected: single tool step estimated at ${stepTokens.toLocaleString('en-US')} tokens (limit: ${config.max_step_tokens.toLocaleString('en-US')}). Filter or paginate large outputs/files instead of flooding context.`;
    alerts.push({
      type: 'token_spike',
      severity: config.spike_action === 'block' ? 'critical' : 'warn',
      ruleId: 'token-spike-step',
      title: 'Single-step token spike detected',
      message: spikeReason,
      metadata: {
        stepTokens,
        maxStepTokens: config.max_step_tokens,
        toolName: event.toolName,
        target: event.target.slice(0, 120),
      },
    });
    promoteDecision(config.spike_action, spikeReason);
  }

  // 2. Progress-aware zero-progress token burn check (PreToolUse only)
  // Never penalize ephemeral subagents (e.g. read-only browser/research workers), turns actively
  // writing productive source code, or UI/meta/bookkeeping tools.
  if (
    event.phase === 'pre' &&
    !event.isSubagent &&
    !isProductiveProgress(event.actionType, event.target) &&
    !isBookkeepingOrMetaTool(event.toolName, event.actionType, event.target)
  ) {
    let callsSinceCodeWrite = 0;
    let callsSinceLastWarn: number | null = null;
    for (const prev of recentEvents) {
      if (prev.decision === 'block') {
        continue;
      }
      if (isBookkeepingOrMetaTool(prev.toolName, prev.actionType, prev.target)) {
        continue;
      }
      if (isProductiveProgress(prev.actionType, prev.target)) {
        break;
      }
      if (callsSinceLastWarn === null && prev.matchedRuleId === 'token-zero-progress-burn') {
        callsSinceLastWarn = callsSinceCodeWrite;
      }
      callsSinceCodeWrite += 1;
    }

    const projectedTotalTokens =
      sessionTotalTokens +
      estimate.inputTokens +
      estimate.cachedInputTokens +
      estimate.outputTokens;

    const cooldown = Math.max(1, config.warn_cooldown_calls ?? 15);
    const withinWarnCooldown =
      config.misuse_action === 'warn' &&
      callsSinceLastWarn !== null &&
      callsSinceLastWarn < cooldown;

    if (
      !withinWarnCooldown &&
      callsSinceCodeWrite >= config.zero_progress_call_threshold &&
      projectedTotalTokens >= config.zero_progress_token_threshold
    ) {
      const misuseReason = `Behavioral token misuse detected: ${callsSinceCodeWrite} consecutive tool calls (${projectedTotalTokens.toLocaleString('en-US')} session tokens) with zero source-code edits. Make a concrete code change or stop instead of spinning.`;
      alerts.push({
        type: 'token_misuse',
        severity: config.misuse_action === 'block' ? 'critical' : 'warn',
        ruleId: 'token-zero-progress-burn',
        title: 'Zero-progress token burn detected',
        message: misuseReason,
        metadata: {
          callsSinceCodeWrite,
          callThreshold: config.zero_progress_call_threshold,
          projectedTotalTokens,
          tokenThreshold: config.zero_progress_token_threshold,
        },
      });
      promoteDecision(config.misuse_action, misuseReason);
    }
  }

  return {
    triggered: alerts.length > 0,
    decision,
    reason,
    alerts,
  };
}

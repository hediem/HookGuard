import crypto from 'node:crypto';
import type { ActionType, Decision, EvaluationAlert, NormalizedHookEvent } from '../adapters/types.js';
import type { LoopDetectionConfig } from '../config/schema.js';

export interface HistoricalToolEvent {
  actionType: ActionType;
  target: string;
  normalizedHash: string;
  isError: boolean;
  createdAt: number;
  toolName?: string;
  decision?: Decision;
  matchedRuleId?: string | null;
}

export interface LoopCheckResult {
  triggered: boolean;
  decision?: 'block' | 'warn';
  reason?: string;
  alert?: EvaluationAlert;
}

export function normalizeTargetForHash(actionType: ActionType, target: string): string {
  const trimmed = target.trim();
  if (actionType === 'file_read' || actionType === 'file_write') {
    return trimmed.replace(/\\/g, '/').toLowerCase();
  }
  // Collapse redundant whitespace in shell commands
  return trimmed.replace(/\s+/g, ' ');
}

export function computeTargetHash(actionType: ActionType, target: string): string {
  const normalized = normalizeTargetForHash(actionType, target);
  return crypto
    .createHash('sha256')
    .update(`${actionType}:${normalized}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * Evaluates whether the incoming tool event indicates an unproductive loop or file thrashing.
 * `recentEvents` must be ordered newest-first (DESC by createdAt).
 */
export function evaluateLoopDetection(
  event: NormalizedHookEvent,
  recentEvents: HistoricalToolEvent[],
  config: LoopDetectionConfig,
): LoopCheckResult {
  if (!config.enabled || !event.target) {
    return { triggered: false };
  }

  const currentHash = computeTargetHash(event.actionType, event.target);
  const now = event.timestamp;

  // 1. Repeated shell command without any intervening file write
  if (event.actionType === 'shell') {
    let consecutiveFailures = 0;
    let consecutiveSameNoEdit = 0;
    const windowStart = now - config.command_window_seconds * 1000;

    for (const prev of recentEvents) {
      if (prev.actionType === 'file_write') {
        // Agent modified code between runs; reset streak
        break;
      }
      if (prev.actionType === 'shell' && prev.normalizedHash === currentHash) {
        if (prev.createdAt >= windowStart) {
          consecutiveSameNoEdit += 1;
        }
        if (prev.isError) {
          consecutiveFailures += 1;
        }
      }
    }

    if (consecutiveFailures >= config.max_repeated_failures) {
      const reason = `Loop detected: command "${event.target.slice(0, 80)}" failed ${consecutiveFailures} consecutive times with no file changes in between.`;
      return {
        triggered: true,
        decision: config.action,
        reason,
        alert: {
          type: 'loop_detected',
          severity: config.action === 'block' ? 'critical' : 'warn',
          ruleId: 'loop-repeated-failures',
          title: 'Repeated failing command loop',
          message: reason,
          metadata: {
            command: event.target,
            consecutiveFailures,
            threshold: config.max_repeated_failures,
          },
        },
      };
    }

    // Fallback for hosts that don't populate PostToolUse.error on non-zero shell exit codes:
    // running the exact same command N consecutive times with zero file edits in between is a loop.
    if (consecutiveSameNoEdit >= config.max_repeated_failures) {
      const reason = `Loop detected: command "${event.target.slice(0, 80)}" ran ${consecutiveSameNoEdit} consecutive times with no file changes in between.`;
      return {
        triggered: true,
        decision: config.action,
        reason,
        alert: {
          type: 'loop_detected',
          severity: config.action === 'block' ? 'critical' : 'warn',
          ruleId: 'loop-consecutive-command',
          title: 'Consecutive identical command loop',
          message: reason,
          metadata: {
            command: event.target,
            consecutiveRuns: consecutiveSameNoEdit,
            threshold: config.max_repeated_failures,
          },
        },
      };
    }

    // 2. High-frequency identical command within sliding window (even across other commands)
    const sameCmdInWindow = recentEvents.filter(
      (prev) =>
        prev.actionType === 'shell' &&
        prev.normalizedHash === currentHash &&
        prev.createdAt >= windowStart,
    ).length;

    if (sameCmdInWindow >= config.max_same_command) {
      const reason = `Loop detected: command "${event.target.slice(0, 80)}" has already run ${sameCmdInWindow} times in the last ${config.command_window_seconds}s.`;
      return {
        triggered: true,
        decision: config.action,
        reason,
        alert: {
          type: 'loop_detected',
          severity: config.action === 'block' ? 'critical' : 'warn',
          ruleId: 'loop-command-frequency',
          title: 'Repeated command frequency limit',
          message: reason,
          metadata: {
            command: event.target,
            occurrences: sameCmdInWindow,
            windowSeconds: config.command_window_seconds,
          },
        },
      };
    }
  }

  // 3. File thrashing: editing the same file repeatedly in a short window
  if (event.actionType === 'file_write') {
    const windowStart = now - config.file_thrash_window_seconds * 1000;
    const editsInWindow = recentEvents.filter(
      (prev) =>
        prev.actionType === 'file_write' &&
        prev.normalizedHash === currentHash &&
        prev.createdAt >= windowStart,
    ).length;

    if (editsInWindow >= config.file_thrash_threshold) {
      const thrashAction = config.file_thrash_action ?? 'warn';
      const reason = `File thrashing detected: "${event.target}" was edited ${editsInWindow} times in the last ${config.file_thrash_window_seconds}s.`;
      return {
        triggered: true,
        decision: thrashAction,
        reason,
        alert: {
          type: 'file_thrash',
          severity: thrashAction === 'block' ? 'critical' : 'warn',
          ruleId: 'loop-file-thrash',
          title: 'Rapid repeated file edits',
          message: reason,
          metadata: {
            file: event.target,
            editsInWindow,
            windowSeconds: config.file_thrash_window_seconds,
          },
        },
      };
    }
  }

  return { triggered: false };
}

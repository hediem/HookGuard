import type { EvaluationAlert, NormalizedHookEvent } from '../adapters/types.js';
import type { BloatDetectionConfig } from '../config/schema.js';
import type { HistoricalToolEvent } from './loop-detector.js';
import { globToRegExp } from './rules.js';

export interface BloatCheckResult {
  triggered: boolean;
  decision?: 'block' | 'warn';
  reason?: string;
  alert?: EvaluationAlert;
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

export function isDocOrReceiptFile(filePath: string): boolean {
  const normalized = normalizePath(filePath).toLowerCase();
  const basename = normalized.split('/').pop() ?? normalized;

  if (basename.endsWith('.md') || basename.endsWith('.txt') || basename.endsWith('.rst')) {
    return true;
  }

  if (
    basename.endsWith('.json') &&
    (basename.includes('receipt') ||
      basename.includes('policy') ||
      basename.includes('handoff') ||
      basename.includes('report'))
  ) {
    return true;
  }

  return false;
}

function matchesAnyGlob(filePath: string, globs: string[]): boolean {
  const normalized = normalizePath(filePath);
  const basename = normalized.split('/').pop() ?? normalized;
  for (const pattern of globs) {
    const re = globToRegExp(pattern, false);
    if (re.test(normalized) || re.test(basename)) {
      return true;
    }
  }
  return false;
}

/**
 * Detects agent bureaucracy/bloat:
 * 1. Oversized HANDOFF.md writes (violating <= 15 lines / concise handoff discipline)
 * 2. Consecutive doc/receipt/policy file writes with zero intervening code edits
 */
export function evaluateBloatDetection(
  event: NormalizedHookEvent,
  recentEvents: HistoricalToolEvent[],
  config: BloatDetectionConfig,
): BloatCheckResult {
  if (!config.enabled || event.actionType !== 'file_write' || !event.target) {
    return { triggered: false };
  }

  // 1. Handoff file size cap
  if (
    matchesAnyGlob(event.target, config.handoff_globs) &&
    event.rawInputChars > config.max_handoff_bytes
  ) {
    const reason = `Bloat detected: write to "${event.target}" is ${event.rawInputChars} bytes (limit: ${config.max_handoff_bytes} bytes). Keep HANDOFF.md concise (<=15 lines).`;
    return {
      triggered: true,
      decision: config.action,
      reason,
      alert: {
        type: 'bloat_detected',
        severity: config.action === 'block' ? 'critical' : 'warn',
        ruleId: 'bloat-handoff-size',
        title: 'Oversized HANDOFF file write',
        message: reason,
        metadata: {
          file: event.target,
          inputChars: event.rawInputChars,
          limitBytes: config.max_handoff_bytes,
        },
      },
    };
  }

  // 2. Consecutive doc/receipt writes without touching code
  if (isDocOrReceiptFile(event.target)) {
    const windowStart = event.timestamp - config.doc_window_seconds * 1000;
    let consecutiveDocWrites = 0;

    for (const prev of recentEvents) {
      if (prev.createdAt < windowStart) {
        break;
      }
      if (prev.actionType !== 'file_write') {
        continue;
      }
      if (isDocOrReceiptFile(prev.target)) {
        consecutiveDocWrites += 1;
      } else {
        // Real code file was modified; reset streak
        break;
      }
    }

    if (consecutiveDocWrites >= config.max_doc_writes_without_code) {
      const reason = `Bloat detected: ${consecutiveDocWrites} consecutive doc/receipt file writes in the last ${config.doc_window_seconds}s with no code edits. Avoid mid-run policy/receipt bureaucracy.`;
      return {
        triggered: true,
        decision: config.action,
        reason,
        alert: {
          type: 'bloat_detected',
          severity: config.action === 'block' ? 'critical' : 'warn',
          ruleId: 'bloat-doc-churn',
          title: 'Excessive doc/receipt churn without code changes',
          message: reason,
          metadata: {
            file: event.target,
            consecutiveDocWrites,
            threshold: config.max_doc_writes_without_code,
            windowSeconds: config.doc_window_seconds,
          },
        },
      };
    }
  }

  return { triggered: false };
}

import type { EvaluationAlert, NormalizedHookEvent } from '../adapters/types.js';
import type { ConcurrencyGuardConfig } from '../config/schema.js';

export interface ActiveInFlightCommand {
  sessionId: string;
  target: string;
  createdAt: number;
}

export interface ConcurrencyCheckResult {
  triggered: boolean;
  decision?: 'block' | 'warn';
  reason?: string;
  alert?: EvaluationAlert;
}

export function isHeavyCommand(command: string, patterns: string[]): boolean {
  if (!command) return false;
  for (const pattern of patterns) {
    try {
      const re = new RegExp(pattern, 'i');
      if (re.test(command)) return true;
    } catch {
      // Invalid regex should never crash hook evaluation
    }
  }
  return false;
}

/**
 * Enforces hardware-aware heavy-command concurrency limits across parallel agent lanes
 * sharing the local SQLite database (e.g. max_concurrent=1 for next build / Docker / Playwright).
 */
export function evaluateConcurrencyGuard(
  event: NormalizedHookEvent,
  inFlightCommands: ActiveInFlightCommand[],
  config: ConcurrencyGuardConfig,
): ConcurrencyCheckResult {
  if (!config.enabled || event.actionType !== 'shell' || !event.target) {
    return { triggered: false };
  }

  if (!isHeavyCommand(event.target, config.patterns)) {
    return { triggered: false };
  }

  const activeHeavy = inFlightCommands.filter((cmd) => isHeavyCommand(cmd.target, config.patterns));

  if (activeHeavy.length >= config.max_concurrent) {
    const holder = activeHeavy[0];
    const reason = `Heavy command slot busy (${activeHeavy.length}/${config.max_concurrent} active): session "${holder.sessionId}" is currently running "${holder.target.slice(0, 60)}". Wait for it to finish before starting another heavy build/Docker/test run.`;
    return {
      triggered: true,
      decision: config.action,
      reason,
      alert: {
        type: 'concurrency_limit',
        severity: config.action === 'block' ? 'critical' : 'warn',
        ruleId: 'concurrency-heavy-slot',
        title: 'Heavy command concurrency limit reached',
        message: reason,
        metadata: {
          command: event.target,
          activeCount: activeHeavy.length,
          maxConcurrent: config.max_concurrent,
          activeSessions: activeHeavy.map((h) => h.sessionId),
        },
      },
    };
  }

  return { triggered: false };
}

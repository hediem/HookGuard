import { openDatabase } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';

export interface SessionExtendOptions {
  sessionId?: string;
  addCalls?: number;
  addBudgetUsd?: number;
  dbPath?: string;
  json?: boolean;
}

export async function runSessionExtendCommand(options: SessionExtendOptions = {}): Promise<void> {
  const addCalls = options.addCalls !== undefined ? Math.trunc(options.addCalls) : 100;
  const addBudgetUsd = options.addBudgetUsd !== undefined ? Number(options.addBudgetUsd) : 0;

  if ((!Number.isFinite(addCalls) || addCalls < 0) || (!Number.isFinite(addBudgetUsd) || addBudgetUsd < 0)) {
    throw new Error('Values for --calls and --budget must be non-negative numbers.');
  }
  if (addCalls === 0 && addBudgetUsd === 0) {
    throw new Error('Specify a positive increment via --calls <n> and/or --budget <usd>.');
  }

  const db = openDatabase(options.dbPath);
  try {
    const repo = new HookGuardRepository(db);
    const updated = repo.extendSession({
      sessionId: options.sessionId,
      addCalls,
      addBudgetUsd,
    });

    if (!updated) {
      throw new Error(
        options.sessionId
          ? `No session matching "${options.sessionId}" found.`
          : 'No recorded sessions found to extend.',
      );
    }

    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: true, addedCalls: addCalls, addedBudgetUsd: addBudgetUsd, session: updated }, null, 2)}\n`,
      );
      return;
    }

    process.stdout.write(`Extended session ${updated.id}:\n`);
    if (addCalls > 0) {
      process.stdout.write(`  + Added turn allowance: +${addCalls} calls (total extra: +${updated.extra_calls ?? 0})\n`);
    }
    if (addBudgetUsd > 0) {
      process.stdout.write(
        `  + Added budget allowance: +$${addBudgetUsd.toFixed(2)} (new cap: $${updated.budget_limit_usd.toFixed(2)})\n`,
      );
    }
    process.stdout.write(`  = Status: ${updated.status}\n`);
  } finally {
    db.close();
  }
}

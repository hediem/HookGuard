import { loadConfig } from '../config/loader.js';
import { openDatabase } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';

export interface PruneCommandOptions {
  days?: number;
  cwd?: string;
  configPath?: string;
  dbPath?: string;
  json?: boolean;
  now?: number;
}

export async function runPruneCommand(options: PruneCommandOptions = {}): Promise<void> {
  let configuredDays: number | undefined;
  try {
    const loaded = await loadConfig(options.cwd ?? process.cwd(), options.configPath);
    configuredDays = loaded.config.retention_days;
  } catch {
    // Fall back to default retention window if config has errors
  }

  const days = options.days ?? configuredDays ?? 30;
  if (!Number.isFinite(days) || days < 0) {
    throw new Error('Option --days must be a non-negative number.');
  }

  const cutoffMs = (options.now ?? Date.now()) - Math.round(days * 86_400_000);
  const db = openDatabase(options.dbPath);
  try {
    const repo = new HookGuardRepository(db);
    const result = repo.pruneOldRecords(cutoffMs);

    if (options.json) {
      process.stdout.write(`${JSON.stringify({ ok: true, days, cutoffMs, ...result }, null, 2)}\n`);
      return;
    }

    process.stdout.write(`Pruned HookGuard telemetry older than ${days} day(s):\n`);
    process.stdout.write(
      `  Sessions: ${result.deletedSessions} | Events: ${result.deletedEvents} | Alerts: ${result.deletedAlerts} | Leases: ${result.deletedGrants}\n`,
    );
  } finally {
    db.close();
  }
}

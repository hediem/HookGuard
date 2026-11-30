import { detectAdapter } from '../adapters/detect.js';
import type { AgentType } from '../adapters/types.js';
import { getDefaultConfig } from '../config/defaults.js';
import { loadConfig } from '../config/loader.js';
import { estimateEventCost } from '../engine/budget.js';
import { computeTargetHash } from '../engine/loop-detector.js';
import { openDatabase } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';
import { readStdinJson } from '../utils/stdin.js';

export interface LogCommandOptions {
  adapter?: AgentType;
  configPath?: string;
}

export async function runLogCommand(options: LogCommandOptions = {}): Promise<void> {
  let payload: Record<string, unknown>;
  try {
    payload = await readStdinJson();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid stdin payload';
    process.stderr.write(`[HookGuard] Warning: ${message}\n`);
    process.stdout.write('{}\n');
    return;
  }

  const adapter = detectAdapter(payload, options.adapter);
  const event = adapter.parse(payload, 'post');

  let config = getDefaultConfig();
  try {
    config = loadConfig(event.cwd, options.configPath).config;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid config';
    process.stderr.write(`[HookGuard] Config error, falling back to defaults: ${message}\n`);
  }

  const db = openDatabase();
  try {
    const repo = new HookGuardRepository(db);
    const normalizedHash = computeTargetHash(event.actionType, event.target);
    const costEstimate = estimateEventCost(event, config.budget);

    repo.recordPostToolEvent(
      event,
      normalizedHash,
      costEstimate,
      config.budget.session_limit_usd,
    );

    const response = adapter.formatPostToolResponse();
    process.stdout.write(`${JSON.stringify(response)}\n`);
  } finally {
    db.close();
  }
}

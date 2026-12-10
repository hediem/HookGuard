import type { ActionType } from '../adapters/types.js';
import { openDatabase } from '../storage/db.js';
import { type AllowOnceGrantRecord, HookGuardRepository } from '../storage/repository.js';

export interface AllowOnceCommandOptions {
  cmd?: string;
  file?: string;
  mcp?: string;
  action?: 'read' | 'write';
  ttlSeconds?: number;
  dbPath?: string;
  json?: boolean;
}

export function createAllowOnceLease(options: AllowOnceCommandOptions): AllowOnceGrantRecord {
  const isCommand = Boolean(options.cmd);
  const isMcp = Boolean(options.mcp);
  const actionType: ActionType = isCommand
    ? 'shell'
    : isMcp
      ? 'mcp'
      : options.action === 'write'
        ? 'file_write'
        : 'file_read';
  const target = (options.cmd ?? options.mcp ?? options.file ?? '').trim();
  if (!target) {
    throw new Error('Specify --cmd "<command>", --file "<path>", or --mcp "<server/tool>".');
  }

  const db = openDatabase(options.dbPath);
  try {
    const repo = new HookGuardRepository(db);
    return repo.createAllowOnceGrant({
      actionType,
      target,
      ttlSeconds: options.ttlSeconds ?? 300,
    });
  } finally {
    db.close();
  }
}

export async function runAllowOnceCommand(options: AllowOnceCommandOptions = {}): Promise<void> {
  if (!options.cmd && !options.file && !options.mcp) {
    process.stderr.write(
      'Usage: hookguard allow-once --cmd "<command>" | --file "<path>" [--action read|write] | --mcp "<server/tool>" [--ttl <seconds>]\n',
    );
    process.exitCode = 1;
    return;
  }

  const grant = createAllowOnceLease(options);
  const ttlSec = Math.max(1, Math.round((grant.expires_at - grant.created_at) / 1000));

  if (options.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, grant }, null, 2)}\n`);
    return;
  }

  process.stdout.write('HookGuard Allow-Once Lease Created\n');
  process.stdout.write('==================================\n');
  process.stdout.write(`Grant ID:   #${grant.id}\n`);
  process.stdout.write(`Action:     ${grant.action_type}\n`);
  process.stdout.write(`Target:     ${grant.target}\n`);
  process.stdout.write(`Expires In: ${ttlSec}s (single use — consumed automatically on next matching check)\n`);
}

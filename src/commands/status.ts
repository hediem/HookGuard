import { loadConfig } from '../config/loader.js';
import { openDatabase, resolveDatabasePath } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';
import { enrichSessionsWithAntigravityTitles } from '../utils/antigravity-titles.js';
import { formatProjectDisplayName } from '../utils/project.js';

export interface StatusCommandOptions {
  json?: boolean;
  limit?: number;
  configPath?: string;
}

function formatUsd(val: number): string {
  return `$${val.toFixed(4)}`;
}

function formatAge(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export async function runStatusCommand(options: StatusCommandOptions = {}): Promise<void> {
  const limit = options.limit ?? 10;
  const { config, configPath } = await loadConfig(process.cwd(), options.configPath);
  const dbPath = resolveDatabasePath();
  const db = openDatabase();

  try {
    const repo = new HookGuardRepository(db);
    const overview = repo.getOverviewStats();
    const sessions = enrichSessionsWithAntigravityTitles(repo.listSessions(limit));
    const projects = repo.listProjectRollups(10);
    const alerts = repo.listAlerts({ limit: 5 });

    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({ configPath, dbPath, mode: config.mode, overview, projects, sessions, alerts }, null, 2)}\n`,
      );
      return;
    }

    const lines: string[] = [];
    lines.push('HookGuard Status');
    lines.push('================');
    lines.push(`Mode:       ${config.mode}`);
    lines.push(`Config:     ${configPath ?? '(built-in defaults)'}`);
    lines.push(`Database:   ${dbPath}`);
    lines.push('');
    lines.push(
      `Sessions: ${overview.totalSessions} | Calls: ${overview.totalCalls} | Blocked: ${overview.blockedCalls} | Loops: ${overview.loopAlerts} | Est. Spend: ${formatUsd(overview.totalCostUsd)} | Avg Latency: ${overview.avgLatencyMs}ms`,
    );

    if (projects.length > 0) {
      lines.push('');
      lines.push('Projects / Parallel Lanes:');
      for (const p of projects) {
        const name = formatProjectDisplayName(p.projectId);
        const cachedNote =
          p.estimatedCachedTokens > 0
            ? ` cached=${(p.estimatedCachedTokens / 1000).toFixed(1)}k`
            : '';
        lines.push(
          `  - ${name.padEnd(22)} lanes=${String(p.laneCount).padEnd(3)} calls=${String(p.totalCalls).padEnd(5)} blocked=${String(p.blockedCalls).padEnd(3)} cost=${formatUsd(p.totalCostUsd)}${cachedNote}  ${formatAge(p.lastUpdatedAt)}`,
        );
      }
    }

    if (sessions.length > 0) {
      lines.push('');
      lines.push('Recent Sessions:');
      for (const s of sessions) {
        const pct =
          s.budget_limit_usd > 0
            ? Math.round((s.estimated_cost_usd / s.budget_limit_usd) * 100)
            : 0;
        const shortId = s.id.length > 18 ? `${s.id.slice(0, 18)}...` : s.id;
        lines.push(
          `  - ${shortId.padEnd(21)} [${s.agent.padEnd(11)}] calls=${String(s.total_calls).padEnd(4)} blocked=${String(s.blocked_calls).padEnd(3)} loops=${String(s.loop_alerts).padEnd(2)} cost=${formatUsd(s.estimated_cost_usd)}/${s.budget_limit_usd.toFixed(2)} (${pct}%)  ${formatAge(s.updated_at)}`,
        );
      }
    } else {
      lines.push('');
      lines.push('No sessions recorded yet. Run "hookguard init" to install hooks.');
    }

    if (alerts.length > 0) {
      lines.push('');
      lines.push('Recent Alerts:');
      for (const a of alerts) {
        lines.push(`  [${a.severity.toUpperCase()}] (${a.type}) ${a.message}`);
      }
    }

    process.stdout.write(`${lines.join('\n')}\n`);
  } finally {
    db.close();
  }
}

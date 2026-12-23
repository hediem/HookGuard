import { loadConfig } from '../config/loader.js';
import { openDatabase, resolveDatabasePath } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';
import { enrichSessionsWithAntigravityTitles } from '../utils/antigravity-titles.js';
import { formatProjectDisplayName } from '../utils/project.js';

export interface StatusCommandOptions {
  json?: boolean;
  limit?: number;
  alerts?: number;
  session?: string;
  blocked?: boolean;
  configPath?: string;
}

function clampAlertsLimit(raw?: number, fallback = 5): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.min(500, Math.max(1, Math.trunc(raw)));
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

function formatShortTimestamp(timestampMs: number): string {
  const d = new Date(timestampMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export async function runStatusCommand(options: StatusCommandOptions = {}): Promise<void> {
  const limit = options.limit ?? 10;
  const alertsLimit = clampAlertsLimit(options.alerts, options.session ? 50 : 5);
  const { config, configPath } = await loadConfig(process.cwd(), options.configPath);
  const dbPath = resolveDatabasePath();
  const db = openDatabase();

  try {
    const repo = new HookGuardRepository(db);

    if (typeof options.session === 'string' && options.session.trim().length > 0) {
      const resolved = repo.findSessionsByIdOrPrefix(options.session);
      if (resolved.ambiguous && resolved.ambiguous.length > 0) {
        const matches = resolved.ambiguous.map((s) => ({
          id: s.id,
          agent: s.agent,
          title: s.title,
        }));
        if (options.json) {
          process.stdout.write(
            `${JSON.stringify({ ok: false, error: `Ambiguous session prefix "${options.session.trim()}"`, matches }, null, 2)}\n`,
          );
        } else {
          process.stderr.write(`Ambiguous session prefix "${options.session.trim()}". Matches:\n`);
          for (const m of matches) {
            process.stderr.write(`  - ${m.id} [${m.agent}] ${m.title ?? ''}\n`);
          }
        }
        process.exitCode = 1;
        return;
      }

      if (!resolved.session) {
        const msg = `No session found matching "${options.session.trim()}".`;
        if (options.json) {
          process.stdout.write(`${JSON.stringify({ ok: false, error: msg }, null, 2)}\n`);
        } else {
          process.stderr.write(`${msg}\n`);
        }
        process.exitCode = 1;
        return;
      }

      const [session] = enrichSessionsWithAntigravityTitles([resolved.session]);
      const events = repo.listToolEvents({
        sessionId: session.id,
        decisions: options.blocked ? ['block'] : ['block', 'warn'],
        limit: alertsLimit,
      });
      const alerts = repo.listAlerts({ sessionId: session.id, limit: alertsLimit });

      if (options.json) {
        process.stdout.write(
          `${JSON.stringify({ configPath, dbPath, mode: config.mode, session, events, alerts }, null, 2)}\n`,
        );
        return;
      }

      const lines: string[] = [];
      lines.push('HookGuard Session Status');
      lines.push('========================');
      lines.push(`Session:    ${session.id}${session.title ? ` (${session.title})` : ''}`);
      lines.push(`Agent:      ${session.agent} | Project: ${formatProjectDisplayName(session.project_id ?? session.workspace_path)}`);
      lines.push(
        `Stats:      calls=${session.total_calls} | blocked=${session.blocked_calls} | warned=${session.warned_calls} | loops=${session.loop_alerts} | cost=${formatUsd(session.estimated_cost_usd)}/${session.budget_limit_usd.toFixed(2)} | ${formatAge(session.updated_at)}`,
      );

      lines.push('');
      lines.push(options.blocked ? `Blocked Events (${events.length}):` : `Blocked & Warned Events (${events.length}):`);
      if (events.length === 0) {
        lines.push('  (none)');
      } else {
        for (const ev of events) {
          lines.push(
            `  [${formatShortTimestamp(ev.created_at)}] #${ev.id} [${ev.decision.toUpperCase()}] (${ev.matched_rule_id ?? '-'}) ${ev.action_type}: ${ev.target}${ev.reason ? ` — ${ev.reason}` : ''}`,
          );
        }
      }

      lines.push('');
      lines.push(`Alerts (${alerts.length}):`);
      if (alerts.length === 0) {
        lines.push('  (none)');
      } else {
        for (const a of alerts) {
          lines.push(
            `  [${formatShortTimestamp(a.created_at)}] [${a.severity.toUpperCase()}] (${a.type}/${a.rule_id ?? '-'}) ${a.message}`,
          );
        }
      }

      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const overview = repo.getOverviewStats();
    const sessions = enrichSessionsWithAntigravityTitles(repo.listSessions(limit));
    const projects = repo.listProjectRollups(10);
    const alerts = repo.listAlerts({ limit: alertsLimit });
    const blockedEvents = options.blocked
      ? repo.listToolEvents({ decision: 'block', limit: alertsLimit })
      : undefined;

    if (options.json) {
      const payload: Record<string, unknown> = {
        configPath,
        dbPath,
        mode: config.mode,
        overview,
        projects,
        sessions,
        alerts,
      };
      if (blockedEvents !== undefined) {
        payload.blockedEvents = blockedEvents;
      }
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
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

    if (blockedEvents !== undefined) {
      lines.push('');
      lines.push(`Blocked Events (${blockedEvents.length}):`);
      if (blockedEvents.length === 0) {
        lines.push('  (none)');
      } else {
        for (const ev of blockedEvents) {
          const shortSid = ev.session_id.slice(0, 8);
          lines.push(
            `  [${formatShortTimestamp(ev.created_at)}] #${ev.id} sess=${shortSid} (${ev.matched_rule_id ?? '-'}) ${ev.action_type}: ${ev.target}${ev.reason ? ` — ${ev.reason}` : ''}`,
          );
        }
      }
    }

    if (alerts.length > 0) {
      lines.push('');
      lines.push('Recent Alerts:');
      for (const a of alerts) {
        const shortSid = a.session_id.slice(0, 8);
        lines.push(
          `  [${formatShortTimestamp(a.created_at)}] [${a.severity.toUpperCase()}] (${a.type}/${a.rule_id ?? '-'}) sess=${shortSid} | ${a.message}`,
        );
      }
    }

    process.stdout.write(`${lines.join('\n')}\n`);
  } finally {
    db.close();
  }
}

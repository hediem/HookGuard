import React from 'react';
import {
  getProjectBadgeName,
  getSessionDisplayTitle,
  getSessionTooltip,
  isSubagentSession,
  type OverviewResponse,
  type SessionRecord,
} from '../api/client';

interface BudgetChartProps {
  sessions: SessionRecord[];
  maxCallsPerSession?: number | null;
  contextAdvisor?: OverviewResponse['contextAdvisor'];
  onSelectSession?: (sessionId: string) => void;
  onExtendSession?: (
    sessionId: string,
    payload: { addCalls?: number; addBudgetUsd?: number },
  ) => void;
}

export const BudgetChart: React.FC<BudgetChartProps> = ({
  sessions,
  maxCallsPerSession,
  contextAdvisor,
  onSelectSession,
  onExtendSession,
}) => {
  const topSessions = sessions.slice(0, 8);

  if (topSessions.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-dashed border-border text-sm text-zinc-500">
        No session budget data yet. Trigger an agent tool call to populate metrics.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {topSessions.map((session) => {
        const limit = session.budget_limit_usd > 0 ? session.budget_limit_usd : 5;
        const pct = Math.min(100, (session.estimated_cost_usd / limit) * 100);
        const effectiveCallCap =
          maxCallsPerSession && maxCallsPerSession > 0
            ? maxCallsPerSession + (session.extra_calls ?? 0)
            : null;
        const callPct = effectiveCallCap
          ? Math.min(100, (session.total_calls / effectiveCallCap) * 100)
          : 0;

        const highestPct = Math.max(pct, callPct);
        const barColor =
          highestPct >= 100 || session.status === 'budget_exceeded'
            ? 'bg-rose-500'
            : highestPct >= 80
              ? 'bg-amber-400'
              : 'bg-indigo-500';

        const needsExtend =
          highestPct >= 80 ||
          session.status === 'budget_exceeded' ||
          session.status === 'budget_warned';

        const displayTitle = getSessionDisplayTitle(session);
        const projectBadge = getProjectBadgeName(session.project_id ?? session.workspace_path);
        const tooltip = getSessionTooltip(session);
        const activeCtx = session.active_context_tokens ?? 0;
        const isSubagent = isSubagentSession(session);
        const warnTok = contextAdvisor?.warnTokens ?? 140000;
        const critTok = contextAdvisor?.criticalTokens ?? 200000;
        const advisorEnabled = contextAdvisor?.enabled ?? true;
        const needsCompact = advisorEnabled && !isSubagent && activeCtx >= warnTok;
        const isCriticalCtx = advisorEnabled && !isSubagent && activeCtx >= critTok;

        return (
          <div
            key={session.id}
            onClick={() => onSelectSession?.(session.id)}
            className={`space-y-1.5 rounded-lg p-1.5 -mx-1.5 transition-colors ${
              onSelectSession ? 'cursor-pointer hover:bg-elevated/40' : ''
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 min-w-0 truncate">
                <span
                  dir="auto"
                  title={tooltip}
                  className={`text-zinc-200 truncate max-w-[210px] ${
                    session.title ? 'font-medium' : 'font-mono'
                  }`}
                >
                  {displayTitle}
                </span>
                <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400 border border-border">
                  {session.agent}
                </span>
                <span
                  title={session.project_id ?? session.workspace_path}
                  className="shrink-0 rounded bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300 border border-indigo-500/25 truncate max-w-[110px]"
                >
                  {projectBadge}
                </span>
                {isSubagent && (
                  <span
                    title="Ephemeral subagent session (cannot run /compact interactively)"
                    className="shrink-0 rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] text-violet-300 border border-violet-500/30"
                  >
                    Subagent
                  </span>
                )}
                {needsCompact && (
                  <span
                    title={`Active context: ~${Math.round(activeCtx / 1000)}K tokens — run /compact to speed up replies`}
                    className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium border ${
                      isCriticalCtx
                        ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                        : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                    }`}
                  >
                    ⚡ Needs /compact
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-400 shrink-0">
                <span>
                  <span className="text-zinc-200">${session.estimated_cost_usd.toFixed(4)}</span>
                  <span className="text-zinc-600"> / ${limit.toFixed(2)}</span>
                </span>
                {effectiveCallCap ? (
                  <span className="text-zinc-500">
                    ({session.total_calls}/{effectiveCallCap} calls)
                  </span>
                ) : (
                  <span className="text-zinc-500">({pct.toFixed(0)}%)</span>
                )}

                {needsExtend && onExtendSession && (
                  <span
                    className="inline-flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onExtendSession(session.id, { addCalls: 100 })}
                      className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                      title="Add +100 calls"
                    >
                      +100c
                    </button>
                    <button
                      type="button"
                      onClick={() => onExtendSession(session.id, { addBudgetUsd: 5 })}
                      className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                      title="Add +$5.00 budget"
                    >
                      +$5
                    </button>
                  </span>
                )}
              </div>
            </div>

            <div className="relative h-2 w-full overflow-hidden rounded-full bg-zinc-900 border border-border/60">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                style={{ width: `${Math.max(highestPct, 1.5)}%` }}
              />
              <div
                className="absolute top-0 bottom-0 w-px bg-amber-400/50"
                style={{ left: '80%' }}
                title="80% warning threshold"
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

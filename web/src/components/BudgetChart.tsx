import React from 'react';
import {
  getProjectBadgeName,
  getSessionDisplayTitle,
  getSessionTooltip,
  type SessionRecord,
} from '../api/client';

interface BudgetChartProps {
  sessions: SessionRecord[];
}

export const BudgetChart: React.FC<BudgetChartProps> = ({ sessions }) => {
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
        const barColor =
          pct >= 100
            ? 'bg-rose-500'
            : pct >= 80
              ? 'bg-amber-400'
              : 'bg-indigo-500';
        const displayTitle = getSessionDisplayTitle(session);
        const projectBadge = getProjectBadgeName(session.workspace_path);
        const tooltip = getSessionTooltip(session);

        return (
          <div key={session.id} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 min-w-0 truncate">
                <span
                  dir="auto"
                  title={tooltip}
                  className={`text-zinc-200 truncate max-w-[240px] ${
                    session.title ? 'font-medium' : 'font-mono'
                  }`}
                >
                  {displayTitle}
                </span>
                <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400 border border-border">
                  {session.agent}
                </span>
                <span
                  title={session.workspace_path}
                  className="shrink-0 rounded bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300 border border-indigo-500/25 truncate max-w-[120px]"
                >
                  {projectBadge}
                </span>
              </div>
              <div className="font-mono text-zinc-400 shrink-0">
                <span className="text-zinc-200">${session.estimated_cost_usd.toFixed(4)}</span>
                <span className="text-zinc-600"> / ${limit.toFixed(2)}</span>
                <span className="ml-2 text-zinc-500">({pct.toFixed(0)}%)</span>
                {session.estimated_cached_tokens > 0 && (
                  <span className="ml-2 text-[10px] text-indigo-300/80" title="Estimated cached input tokens">
                    [{(session.estimated_cached_tokens / 1000).toFixed(1)}k cached]
                  </span>
                )}
              </div>
            </div>
            <div className="relative h-2 w-full overflow-hidden rounded-full bg-zinc-900 border border-border/60">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                style={{ width: `${Math.max(pct, 1.5)}%` }}
              />
              {/* 80% warning marker */}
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

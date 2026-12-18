import {
  Download,
  PlusCircle,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  getProjectBadgeName,
  getSessionDisplayTitle,
  getShortSessionId,
  isSubagentSession,
  type OverviewResponse,
  type SessionRecord,
  type ToolEventRecord,
} from '../api/client';
import { PaginationBar } from './PaginationBar';

interface SessionDrawerProps {
  sessionId: string | null;
  initialSession?: SessionRecord | null;
  maxCallsPerSession?: number | null;
  contextAdvisor?: OverviewResponse['contextAdvisor'];
  refreshToken: number;
  onClose: () => void;
  onExtendSession: (
    sessionId: string,
    payload: { addCalls?: number; addBudgetUsd?: number },
  ) => Promise<SessionRecord | null>;
  onDeleteSession: (sessionId: string) => Promise<void>;
  onAllowOnceFromEvent: (ev: ToolEventRecord) => Promise<void>;
  onCreateRuleFromEvent: (ev: ToolEventRecord) => Promise<void>;
}

function timeAgo(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatContextWindow(tokens?: number): string {
  if (!tokens || tokens <= 0) return '0 ctx';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M ctx`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K ctx`;
  return `${tokens} ctx`;
}

function DecisionBadge({ decision }: { decision: string }) {
  const styles =
    decision === 'block'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : decision === 'warn'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';

  return (
    <span
      className={`inline-flex items-center rounded px-2 py-0.5 text-[10px] font-mono uppercase border ${styles}`}
    >
      {decision}
    </span>
  );
}

export const SessionDrawer: React.FC<SessionDrawerProps> = ({
  sessionId,
  initialSession,
  maxCallsPerSession,
  contextAdvisor,
  refreshToken,
  onClose,
  onExtendSession,
  onDeleteSession,
  onAllowOnceFromEvent,
  onCreateRuleFromEvent,
}) => {
  const [session, setSession] = useState<SessionRecord | null>(initialSession ?? null);
  const [events, setEvents] = useState<ToolEventRecord[]>([]);
  const [totalEvents, setTotalEvents] = useState(0);
  const [limit, setLimit] = useState(20);
  const [offset, setOffset] = useState(0);
  const [decisionFilter, setDecisionFilter] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [eventsLoading, setEventsLoading] = useState(false);

  const [customCalls, setCustomCalls] = useState('');
  const [customBudget, setCustomBudget] = useState('');
  const [extending, setExtending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (initialSession && initialSession.id === sessionId) {
      setSession(initialSession);
    }
  }, [initialSession, sessionId]);

  useEffect(() => {
    setOffset(0);
    setDecisionFilter('all');
    setSearchInput('');
    setDebouncedSearch('');
    setConfirmDelete(false);
    setCustomCalls('');
    setCustomBudget('');
  }, [sessionId]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setOffset(0);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    if (!sessionId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sessionId, onClose]);

  const fetchSessionAndEvents = useCallback(async () => {
    if (!sessionId) return;
    setEventsLoading(true);
    try {
      const [sessRes, evRes] = await Promise.all([
        api.getSession(sessionId).catch(() => null),
        api.getEvents({
          sessionId,
          decision: decisionFilter,
          search: debouncedSearch || undefined,
          limit,
          offset,
        }),
      ]);
      if (sessRes?.session) {
        setSession(sessRes.session);
      }
      setEvents(evRes.events);
      setTotalEvents(evRes.total ?? evRes.events.length);
    } finally {
      setEventsLoading(false);
    }
  }, [sessionId, decisionFilter, debouncedSearch, limit, offset]);

  useEffect(() => {
    void fetchSessionAndEvents();
  }, [fetchSessionAndEvents, refreshToken]);

  if (!sessionId) return null;

  const displayTitle = session ? getSessionDisplayTitle(session) : sessionId;
  const projectBadge = session
    ? getProjectBadgeName(session.project_id ?? session.workspace_path)
    : 'workspace';
  const budgetLimit = session && session.budget_limit_usd > 0 ? session.budget_limit_usd : 5;
  const budgetPct = session
    ? Math.min(100, (session.estimated_cost_usd / budgetLimit) * 100)
    : 0;

  const effectiveCallLimit =
    maxCallsPerSession && maxCallsPerSession > 0
      ? maxCallsPerSession + (session?.extra_calls ?? 0)
      : null;
  const callPct =
    session && effectiveCallLimit
      ? Math.min(100, (session.total_calls / effectiveCallLimit) * 100)
      : null;

  const activeCtxTokens = session?.active_context_tokens ?? 0;
  const compactCount = session?.compact_count ?? 0;
  const isSubagent = isSubagentSession(session);
  const advisorEnabled = contextAdvisor?.enabled ?? true;
  const warnTokens = contextAdvisor?.warnTokens ?? 140000;
  const criticalTokens = contextAdvisor?.criticalTokens ?? 200000;
  const needsCompact = advisorEnabled && !isSubagent && activeCtxTokens >= warnTokens;
  const isCriticalContext = advisorEnabled && !isSubagent && activeCtxTokens >= criticalTokens;

  const handleQuickExtend = async (payload: { addCalls?: number; addBudgetUsd?: number }) => {
    setExtending(true);
    try {
      const updated = await onExtendSession(sessionId, payload);
      if (updated) setSession(updated);
    } finally {
      setExtending(false);
    }
  };

  const handleCustomExtendSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const addCalls = customCalls.trim() ? Math.max(0, Math.trunc(Number(customCalls))) : 0;
    const addBudgetUsd = customBudget.trim() ? Math.max(0, Number(customBudget)) : 0;
    if (addCalls <= 0 && addBudgetUsd <= 0) return;
    setExtending(true);
    try {
      const updated = await onExtendSession(sessionId, {
        addCalls: addCalls > 0 ? addCalls : undefined,
        addBudgetUsd: addBudgetUsd > 0 ? addBudgetUsd : undefined,
      });
      if (updated) setSession(updated);
      setCustomCalls('');
      setCustomBudget('');
    } finally {
      setExtending(false);
    }
  };

  const handleConfirmDelete = async () => {
    setDeleting(true);
    try {
      await onDeleteSession(sessionId);
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Slide-over panel */}
      <aside
        aria-label="Session Inspector"
        className="relative z-50 flex h-full w-full max-w-2xl flex-col border-l border-border bg-canvas shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-border bg-surface px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                dir="auto"
                className="text-sm font-semibold text-zinc-100 truncate max-w-[440px]"
                title={displayTitle}
              >
                {displayTitle}
              </h2>
              <span className="font-mono text-[11px] text-zinc-500">
                #{getShortSessionId(sessionId)}
              </span>
              {session?.status === 'budget_exceeded' && (
                <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-rose-300 border border-rose-500/30">
                  CAPPED
                </span>
              )}
              {isSubagent && (
                <span
                  title="Ephemeral subagent session spawned by a parent chat (cannot run /compact interactively)."
                  className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] text-violet-300 border border-violet-500/30"
                >
                  Subagent
                </span>
              )}
              {needsCompact && (
                <span
                  title={`Active context window reached ~${Math.round(activeCtxTokens / 1000)}K tokens. Run /compact in your agent chat to compress context and speed up replies.`}
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium border ${
                    isCriticalContext
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                  }`}
                >
                  ⚡ Needs /compact
                </span>
              )}
              {compactCount > 0 && (
                <span
                  title={
                    isSubagent
                      ? `Agent runtime automatically checkpointed this subagent ${compactCount} time${compactCount === 1 ? '' : 's'}`
                      : `This session has been compacted ${compactCount} time${compactCount === 1 ? '' : 's'}`
                  }
                  className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 border border-sky-500/30"
                >
                  {isSubagent ? `Auto-ckpt ×${compactCount}` : `Compacted ×${compactCount}`}
                </span>
              )}
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
              {session && (
                <>
                  <span className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-300 border border-border">
                    {session.agent}
                  </span>
                  <span
                    title={session.project_id ?? session.workspace_path}
                    className="rounded bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300 border border-indigo-500/25 truncate max-w-[200px]"
                  >
                    {projectBadge}
                  </span>
                  {session.model_name && (
                    <span className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 border border-border truncate max-w-[180px]">
                      {session.model_name}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border bg-elevated p-1.5 text-zinc-400 hover:text-zinc-100 transition-colors"
            title="Close inspector (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Summary & Quota Controls */}
        <div className="border-b border-border bg-surface/60 px-5 py-3.5 space-y-3">
          {session && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
              <div className="rounded-lg border border-border bg-elevated/40 p-2.5">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>Budget ({session.usage_source ?? 'est'})</span>
                  <span className="font-mono text-zinc-200">
                    ${session.estimated_cost_usd.toFixed(4)} / ${budgetLimit.toFixed(2)}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-900">
                  <div
                    className={`h-full rounded-full ${
                      budgetPct >= 100
                        ? 'bg-rose-500'
                        : budgetPct >= 80
                          ? 'bg-amber-400'
                          : 'bg-emerald-500'
                    }`}
                    style={{ width: `${Math.max(budgetPct, 2)}%` }}
                  />
                </div>
              </div>

              <div className="rounded-lg border border-border bg-elevated/40 p-2.5">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>Tool Calls</span>
                  <span className="font-mono text-zinc-200">
                    {session.total_calls}
                    {effectiveCallLimit ? ` / ${effectiveCallLimit}` : ''}
                    {(session.extra_calls ?? 0) > 0 && (
                      <span className="ml-1 text-emerald-400">(+{session.extra_calls})</span>
                    )}
                  </span>
                </div>
                {callPct !== null ? (
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-900">
                    <div
                      className={`h-full rounded-full ${
                        callPct >= 100
                          ? 'bg-rose-500'
                          : callPct >= 80
                            ? 'bg-amber-400'
                            : 'bg-indigo-500'
                      }`}
                      style={{ width: `${Math.max(callPct, 2)}%` }}
                    />
                  </div>
                ) : (
                  <div className="mt-1 font-mono text-[10px] text-zinc-500">
                    {session.blocked_calls} blocked · {session.warned_calls} warned ·{' '}
                    {session.loop_alerts} loops
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-border bg-elevated/40 p-2.5">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>Active Context</span>
                  <span
                    className={`font-mono font-medium ${
                      isCriticalContext
                        ? 'text-rose-300'
                        : needsCompact
                          ? 'text-amber-300'
                          : 'text-zinc-200'
                    }`}
                  >
                    {formatContextWindow(activeCtxTokens)}
                  </span>
                </div>
                <div className="mt-1 font-mono text-[10px] text-zinc-300">
                  {formatTokens(session.estimated_input_tokens)} in ·{' '}
                  {formatTokens(session.estimated_output_tokens)} out ·{' '}
                  <span className="text-indigo-300/90">
                    {formatTokens(session.estimated_cached_tokens)} cached
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Quick + Custom Extend & Export/Delete Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <form onSubmit={handleCustomExtendSubmit} className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={extending}
                onClick={() => void handleQuickExtend({ addCalls: 100 })}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                title="Add +100 calls to this session"
              >
                <PlusCircle className="h-3 w-3" />
                +100 Calls
              </button>
              <button
                type="button"
                disabled={extending}
                onClick={() => void handleQuickExtend({ addBudgetUsd: 5 })}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                title="Add +$5.00 budget allowance to this session"
              >
                <PlusCircle className="h-3 w-3" />
                +$5
              </button>

              <input
                type="number"
                min={1}
                step={10}
                value={customCalls}
                onChange={(e) => setCustomCalls(e.target.value)}
                placeholder="+Calls"
                aria-label="Custom extra calls"
                className="w-20 rounded-md border border-border bg-surface px-2 py-1 font-mono text-[11px] text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
              />
              <input
                type="number"
                min={0.5}
                step={0.5}
                value={customBudget}
                onChange={(e) => setCustomBudget(e.target.value)}
                placeholder="+$USD"
                aria-label="Custom extra USD budget"
                className="w-20 rounded-md border border-border bg-surface px-2 py-1 font-mono text-[11px] text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
              />
              {(customCalls.trim() || customBudget.trim()) && (
                <button
                  type="submit"
                  disabled={extending}
                  className="rounded-md bg-indigo-500 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
                >
                  Apply
                </button>
              )}
            </form>

            <div className="flex items-center gap-1.5">
              <a
                href={api.getSessionExportUrl(sessionId, 'md')}
                download
                className="inline-flex items-center gap-1 rounded-md border border-border bg-elevated px-2 py-1 text-[11px] text-zinc-300 hover:text-zinc-100"
                title="Download Markdown audit report"
              >
                <Download className="h-3 w-3" />
                MD
              </a>
              <a
                href={api.getSessionExportUrl(sessionId, 'json')}
                download
                className="inline-flex items-center gap-1 rounded-md border border-border bg-elevated px-2 py-1 text-[11px] text-zinc-300 hover:text-zinc-100"
                title="Download JSON audit report"
              >
                <Download className="h-3 w-3" />
                JSON
              </a>
              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                  title="Delete this session and its recorded events"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete
                </button>
              ) : (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => void handleConfirmDelete()}
                    className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-50"
                  >
                    {deleting ? 'Deleting...' : 'Confirm?'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded-md border border-border bg-elevated px-1.5 py-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Event Timeline Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface/40 px-5 py-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search command, file path, tool, or rule..."
              className="w-full rounded-md border border-border bg-surface pl-8 pr-3 py-1 text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-1">
            {(['all', 'block', 'warn', 'allow'] as const).map((dec) => (
              <button
                key={dec}
                type="button"
                onClick={() => {
                  setDecisionFilter(dec);
                  setOffset(0);
                }}
                className={`rounded px-2.5 py-1 font-mono text-[11px] uppercase border transition-colors ${
                  decisionFilter === dec
                    ? 'border-indigo-500/40 bg-indigo-500/20 text-indigo-200'
                    : 'border-border bg-surface text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {dec}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Paginated Event List */}
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2">
          {events.length === 0 ? (
            <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-border text-xs text-zinc-500">
              {eventsLoading ? 'Loading events...' : 'No matching tool events in this session.'}
            </div>
          ) : (
            events.map((ev) => {
              const isTurnBlock =
                ev.matched_rule_id === 'budget-turn-limit-exceeded' ||
                ev.matched_rule_id === 'budget-turn-limit-warning' ||
                ev.matched_rule_id === 'max-calls-per-session';
              const isBudgetBlock =
                ev.matched_rule_id === 'budget-limit-exceeded' ||
                ev.matched_rule_id === 'budget-daily-limit-exceeded' ||
                ev.matched_rule_id === 'budget-project-limit-exceeded' ||
                ev.matched_rule_id === 'budget-limit' ||
                ev.matched_rule_id === 'daily-budget-limit' ||
                ev.matched_rule_id === 'project-budget-limit';

              return (
                <div
                  key={ev.id}
                  className="flex items-start justify-between gap-3 rounded-lg border border-border bg-surface/80 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <DecisionBadge decision={ev.decision} />
                      <span className="font-mono font-medium text-zinc-300">{ev.tool_name}</span>
                      <span className="font-mono text-[10px] text-zinc-500">
                        [{ev.action_type}]
                      </span>
                      {ev.matched_rule_id && (
                        <span className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 border border-border">
                          {ev.matched_rule_id}
                        </span>
                      )}
                      {ev.is_error === 1 && (
                        <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-mono text-rose-300">
                          ERROR
                        </span>
                      )}
                    </div>
                    <div
                      className="mt-1 font-mono text-zinc-200 break-all line-clamp-2"
                      title={ev.target}
                    >
                      {ev.target || '(no target)'}
                    </div>
                    {ev.reason && <div className="mt-1 text-[11px] text-zinc-400">{ev.reason}</div>}
                  </div>

                  <div className="flex flex-col items-end gap-1.5 font-mono text-[10px] text-zinc-500 shrink-0">
                    <div>
                      {ev.latency_ms}ms · {timeAgo(ev.created_at)}
                    </div>

                    {ev.decision === 'block' && isTurnBlock && (
                      <button
                        type="button"
                        onClick={() => void handleQuickExtend({ addCalls: 100 })}
                        className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                      >
                        +100 Calls
                      </button>
                    )}

                    {ev.decision === 'block' && isBudgetBlock && (
                      <button
                        type="button"
                        onClick={() => void handleQuickExtend({ addBudgetUsd: 5 })}
                        className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                      >
                        +$5 Budget
                      </button>
                    )}

                    {ev.decision === 'block' && !isTurnBlock && !isBudgetBlock && ev.target && (
                      <button
                        type="button"
                        onClick={() => void onAllowOnceFromEvent(ev)}
                        className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                        title="Grant a 5-minute single-use lease for this action"
                      >
                        Allow Once (5m)
                      </button>
                    )}

                    {ev.decision !== 'block' && ev.target && (
                      <button
                        type="button"
                        onClick={() => void onCreateRuleFromEvent(ev)}
                        className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
                        title="Add a block rule for this target to hookguard.yaml"
                      >
                        + Block Rule
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Server-Side Pagination Bar */}
        <PaginationBar
          total={totalEvents}
          limit={limit}
          offset={offset}
          loading={eventsLoading}
          compact
          itemLabel="events"
          pageSizeOptions={[20, 50, 100]}
          onPageChange={setOffset}
          onPageSizeChange={(nextLimit) => {
            setLimit(nextLimit);
            setOffset(0);
          }}
        />
      </aside>
    </div>
  );
};

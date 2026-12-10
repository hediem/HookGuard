import {
  Activity,
  AlertTriangle,
  DollarSign,
  FileCode2,
  Gauge,
  LayoutDashboard,
  PlusCircle,
  RefreshCw,
  Repeat,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  api,
  getProjectBadgeName,
  getSessionDisplayTitle,
  getSessionTooltip,
  getShortSessionId,
  type AlertRecord,
  type OverviewResponse,
  type ProjectRollup,
  type SessionRecord,
  type ToolEventRecord,
} from './api/client';
import { BudgetChart } from './components/BudgetChart';
import { RulesEditor } from './components/RulesEditor';

type Tab = 'overview' | 'sessions' | 'alerts' | 'rules';

function timeAgo(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

function DecisionBadge({ decision }: { decision: string }) {
  const styles =
    decision === 'block'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : decision === 'warn'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';

  return (
    <span className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-mono uppercase border ${styles}`}>
      {decision}
    </span>
  );
}

function SeverityBadge({ severity }: { severity: string }) {
  const styles =
    severity === 'critical'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : severity === 'warn'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-sky-500/15 text-sky-300 border-sky-500/30';

  return (
    <span className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-mono uppercase border ${styles}`}>
      {severity}
    </span>
  );
}

export const App: React.FC = () => {
  const initialTab = (() => {
    const param = new URLSearchParams(window.location.search).get('tab');
    if (param === 'overview' || param === 'sessions' || param === 'alerts' || param === 'rules') {
      return param;
    }
    return 'overview';
  })();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRollup[]>([]);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [blockedEvents, setBlockedEvents] = useState<ToolEventRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sessionEvents, setSessionEvents] = useState<ToolEventRecord[]>([]);
  const [alertFilter, setAlertFilter] = useState<string>('all');
  const [sessionSearch, setSessionSearch] = useState<string>('');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [alertSearch, setAlertSearch] = useState<string>('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [sseConnected, setSseConnected] = useState(false);
  const [ruleToast, setRuleToast] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, sess, proj, al, blk] = await Promise.all([
        api.getOverview(),
        api.getSessions(50),
        api.getProjects(20),
        api.getAlerts({ limit: 100 }),
        api.getEvents({ decision: 'block', limit: 30 }),
      ]);
      setOverview(ov);
      setSessions(sess.sessions);
      setProjects(proj.projects);
      setAlerts(al.alerts);
      setBlockedEvents(blk.events);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!autoRefresh) {
      setSseConnected(false);
      return;
    }

    if (typeof EventSource !== 'undefined') {
      const es = new EventSource('/api/stream');
      const applyStreamPayload = (raw: string) => {
        try {
          const data = JSON.parse(raw) as {
            overview: OverviewResponse;
            sessions: SessionRecord[];
            projects: ProjectRollup[];
            alerts: AlertRecord[];
            blockedEvents: ToolEventRecord[];
          };
          setOverview(data.overview);
          setSessions(data.sessions);
          setProjects(data.projects);
          setAlerts(data.alerts);
          setBlockedEvents(data.blockedEvents);
          setSseConnected(true);
        } catch {
          // Ignore malformed SSE frames
        }
      };

      es.addEventListener('snapshot', (e) => applyStreamPayload((e as MessageEvent).data));
      es.addEventListener('update', (e) => applyStreamPayload((e as MessageEvent).data));
      es.onerror = () => {
        setSseConnected(false);
      };

      return () => {
        es.close();
        setSseConnected(false);
      };
    }

    const id = setInterval(loadAll, 5000);
    return () => clearInterval(id);
  }, [autoRefresh, loadAll]);

  const handleCreateRuleFromEvent = useCallback(
    async (ev: ToolEventRecord) => {
      try {
        const res = await api.createRuleFromEvent({
          actionType: ev.action_type,
          target: ev.target,
        });
        setRuleToast(`Added block rule "${res.rule.id}" to ${res.configPath}`);
        setTimeout(() => setRuleToast(null), 4000);
      } catch (err) {
        setRuleToast(
          `Failed to create rule: ${err instanceof Error ? err.message : 'Unknown error'}`,
        );
        setTimeout(() => setRuleToast(null), 4000);
      }
    },
    [],
  );

  const handleAllowOnceFromEvent = useCallback(async (ev: ToolEventRecord) => {
    try {
      const res = await api.createAllowOnce({
        actionType: ev.action_type,
        target: ev.target,
        ruleId: ev.matched_rule_id,
        ttlSeconds: 300,
      });
      setRuleToast(`Granted 5m one-time allow lease (#${res.grant.id}) for "${res.grant.target}"`);
      setTimeout(() => setRuleToast(null), 4000);
    } catch (err) {
      setRuleToast(
        `Failed to grant allow-once: ${err instanceof Error ? err.message : 'Unknown error'}`,
      );
      setTimeout(() => setRuleToast(null), 4000);
    }
  }, []);

  const handleExtendSession = useCallback(
    async (sessionId: string, payload: { addCalls?: number; addBudgetUsd?: number }) => {
      try {
        const res = await api.extendSession(sessionId, payload);
        setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
        const parts: string[] = [];
        if (payload.addCalls) parts.push(`+${payload.addCalls} calls`);
        if (payload.addBudgetUsd) parts.push(`+$${payload.addBudgetUsd.toFixed(2)}`);
        setRuleToast(`Extended session #${getShortSessionId(sessionId)} (${parts.join(', ')})`);
        setTimeout(() => setRuleToast(null), 4000);
      } catch (err) {
        setRuleToast(
          `Failed to extend session: ${err instanceof Error ? err.message : 'Unknown error'}`,
        );
        setTimeout(() => setRuleToast(null), 4000);
      }
    },
    [],
  );

  useEffect(() => {
    if (!selectedSessionId) {
      setSessionEvents([]);
      return;
    }
    api.getEvents({ sessionId: selectedSessionId, limit: 100 }).then((res) => {
      setSessionEvents(res.events);
    });
  }, [selectedSessionId, sessions]);

  const sessionMap = useMemo(() => {
    const m = new Map<string, SessionRecord>();
    for (const s of sessions) m.set(s.id, s);
    return m;
  }, [sessions]);

  const distinctProjects = useMemo(() => {
    const set = new Set<string>();
    for (const s of sessions) {
      const badge = getProjectBadgeName(s.workspace_path);
      if (badge) set.add(badge);
    }
    return Array.from(set).sort();
  }, [sessions]);

  const distinctAgents = useMemo(() => {
    const set = new Set<string>();
    for (const s of sessions) {
      if (s.agent) set.add(s.agent);
    }
    return Array.from(set).sort();
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    const q = sessionSearch.trim().toLowerCase();
    return sessions.filter((s) => {
      const proj = getProjectBadgeName(s.workspace_path);
      if (projectFilter !== 'all' && proj !== projectFilter) return false;
      if (agentFilter !== 'all' && s.agent !== agentFilter) return false;
      if (!q) return true;
      return (
        s.id.toLowerCase().includes(q) ||
        (s.title ?? '').toLowerCase().includes(q) ||
        s.workspace_path.toLowerCase().includes(q) ||
        proj.toLowerCase().includes(q) ||
        s.agent.toLowerCase().includes(q)
      );
    });
  }, [sessions, sessionSearch, projectFilter, agentFilter]);

  const filteredAlerts = useMemo(() => {
    const q = alertSearch.trim().toLowerCase();
    return alerts.filter((a) => {
      if (alertFilter !== 'all' && a.type !== alertFilter) return false;
      const sess = sessionMap.get(a.session_id);
      if (projectFilter !== 'all' && sess && getProjectBadgeName(sess.workspace_path) !== projectFilter) {
        return false;
      }
      if (agentFilter !== 'all' && sess && sess.agent !== agentFilter) {
        return false;
      }
      if (!q) return true;
      return (
        a.message.toLowerCase().includes(q) ||
        a.title.toLowerCase().includes(q) ||
        (a.rule_id ?? '').toLowerCase().includes(q) ||
        a.session_id.toLowerCase().includes(q) ||
        (sess?.title ?? '').toLowerCase().includes(q)
      );
    });
  }, [alerts, alertFilter, alertSearch, projectFilter, agentFilter, sessionMap]);

  const navItems: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
    { id: 'sessions', label: 'Sessions', icon: <Terminal className="h-4 w-4" /> },
    { id: 'alerts', label: 'Alerts & Loops', icon: <ShieldAlert className="h-4 w-4" /> },
    { id: 'rules', label: 'Rules (YAML)', icon: <FileCode2 className="h-4 w-4" /> },
  ];

  return (
    <div className="flex min-h-screen bg-canvas text-zinc-100">
      {/* Sidebar */}
      <aside className="w-60 shrink-0 border-r border-border bg-surface/60 px-3 py-5 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-2.5 px-3 pb-6">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-400">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold tracking-tight text-zinc-100">HookGuard</div>
              <div className="text-[11px] text-zinc-500">Local Agent Guardrails</div>
            </div>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-elevated text-zinc-100 border border-border'
                      : 'text-zinc-400 hover:bg-elevated/50 hover:text-zinc-200 border border-transparent'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.id === 'alerts' && alerts.length > 0 && (
                    <span className="ml-auto rounded-full bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-mono text-rose-300">
                      {alerts.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2 border-t border-border pt-4 px-2 text-[11px] text-zinc-500">
          <div className="flex items-center justify-between">
            <span>Mode</span>
            <span
              className={`font-mono uppercase px-1.5 py-0.5 rounded text-[10px] border ${
                overview?.mode === 'enforce'
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                  : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
              }`}
            >
              {overview?.mode ?? 'enforce'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>Avg Overhead</span>
            <span className="font-mono text-zinc-300">
              {overview?.overview.avgLatencyMs ?? 0}ms
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto">
        <header className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-canvas/85 backdrop-blur px-8 py-4">
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-100 capitalize">
              {tab === 'rules' ? 'Rules & Configuration' : tab === 'alerts' ? 'Alerts & Loop Detection' : tab}
            </h1>
            <p className="text-xs text-zinc-500">
              SQLite: <span className="font-mono">{overview?.dbPath ?? '~/.hookguard/data.db'}</span>
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-zinc-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="rounded border-border bg-surface text-indigo-500 focus:ring-0"
              />
              {autoRefresh && sseConnected ? (
                <span className="text-emerald-400">Live (SSE)</span>
              ) : (
                <span>Live (5s)</span>
              )}
            </label>
            <button
              onClick={loadAll}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-elevated transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </header>

        <div className="p-8 max-w-6xl mx-auto space-y-8">
          {tab === 'overview' && (
            <>
              {/* KPI Cards */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard
                  label="Tool Calls Inspected"
                  value={String(overview?.overview.totalCalls ?? 0)}
                  sub={`${overview?.overview.totalSessions ?? 0} recorded sessions`}
                  icon={<Activity className="h-4 w-4 text-indigo-400" />}
                />
                <StatCard
                  label="Blocked Commands"
                  value={String(overview?.overview.blockedCalls ?? 0)}
                  sub={`${overview?.overview.warnedCalls ?? 0} warnings issued`}
                  icon={<ShieldAlert className="h-4 w-4 text-rose-400" />}
                />
                <StatCard
                  label="Loop Alerts"
                  value={String(overview?.overview.loopAlerts ?? 0)}
                  sub="Thrashing & failed retries"
                  icon={<Repeat className="h-4 w-4 text-amber-400" />}
                />
                <StatCard
                  label="Est. Session Spend"
                  value={`$${(overview?.overview.totalCostUsd ?? 0).toFixed(4)}`}
                  sub={`Avg hook latency: ${overview?.overview.avgLatencyMs ?? 0}ms`}
                  icon={<DollarSign className="h-4 w-4 text-emerald-400" />}
                />
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* Session Budget Chart */}
                <section className="rounded-xl border border-border bg-surface p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">Session Budget Usage</h2>
                      <p className="text-xs text-zinc-500">
                        Estimated cost per session vs configured cap
                      </p>
                    </div>
                    <Gauge className="h-4 w-4 text-zinc-500" />
                  </div>
                  <BudgetChart sessions={sessions} />
                </section>

                {/* Recent Blocked Calls */}
                <section className="rounded-xl border border-border bg-surface p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">Recent Blocked Actions</h2>
                      <p className="text-xs text-zinc-500">Stopped before execution</p>
                    </div>
                    <AlertTriangle className="h-4 w-4 text-rose-400" />
                  </div>
                  {blockedEvents.length === 0 ? (
                    <div className="flex h-48 items-center justify-center rounded-lg border border-dashed border-border text-sm text-zinc-500">
                      No blocked actions recorded.
                    </div>
                  ) : (
                    <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                      {blockedEvents.slice(0, 8).map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded-lg border border-border bg-elevated/50 p-3 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-medium text-rose-300 truncate">
                              {ev.target}
                            </span>
                            <span className="text-[11px] text-zinc-500 shrink-0">
                              {timeAgo(ev.created_at)}
                            </span>
                          </div>
                          <div className="mt-1 text-zinc-400">{ev.reason}</div>
                            <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] font-mono text-zinc-500">
                              <div className="flex items-center gap-2">
                                <span>rule: {ev.matched_rule_id ?? 'guard'}</span>
                                <span>•</span>
                                <span>{ev.tool_name}</span>
                              </div>
                              {ev.target && (
                                <button
                                  onClick={() => handleAllowOnceFromEvent(ev)}
                                  className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                  title="Grant a 5-minute single-use lease for the next retry"
                                >
                                  Allow Once (5m)
                                </button>
                              )}
                            </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              {projects.length > 0 && (
                <section className="rounded-xl border border-border bg-surface p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">
                        Projects &amp; Parallel Lanes
                      </h2>
                      <p className="text-xs text-zinc-500">
                        Worktree-aware spend and turn rollups across concurrent agent sessions
                      </p>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-border text-zinc-400">
                        <tr>
                          <th className="pb-2 pr-4 font-medium">Project</th>
                          <th className="pb-2 px-3 font-medium">Lanes</th>
                          <th className="pb-2 px-3 font-medium">Calls</th>
                          <th className="pb-2 px-3 font-medium">Blocked</th>
                          <th className="pb-2 px-3 font-medium">Cached Tokens</th>
                          <th className="pb-2 px-3 font-medium">Total Spend</th>
                          <th className="pb-2 pl-3 font-medium text-right">Updated</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {projects.map((p) => {
                          const label = p.projectId.split('/').pop() || p.projectId;
                          return (
                            <tr key={p.projectId} className="hover:bg-elevated/40">
                              <td className="py-2.5 pr-4 font-mono text-zinc-200" title={p.projectId}>
                                {label}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-indigo-300">
                                {p.laneCount}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-zinc-300">
                                {p.totalCalls}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-rose-300">
                                {p.blockedCalls}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-zinc-400">
                                {p.estimatedCachedTokens > 0
                                  ? `${(p.estimatedCachedTokens / 1000).toFixed(1)}k`
                                  : '-'}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-emerald-300">
                                ${p.totalCostUsd.toFixed(4)}
                              </td>
                              <td className="py-2.5 pl-3 text-right text-zinc-500">
                                {timeAgo(p.lastUpdatedAt)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </>
          )}

          {tab === 'sessions' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
                  <input
                    type="text"
                    value={sessionSearch}
                    onChange={(e) => setSessionSearch(e.target.value)}
                    placeholder="Search session title, ID, or workspace..."
                    className="w-full rounded-lg border border-border bg-surface pl-8 pr-3 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
                  />
                </div>
                <select
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  aria-label="Filter by project"
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-zinc-300 focus:border-indigo-500/50 focus:outline-none"
                >
                  <option value="all">All Projects</option>
                  {distinctProjects.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <select
                  value={agentFilter}
                  onChange={(e) => setAgentFilter(e.target.value)}
                  aria-label="Filter by agent"
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-zinc-300 focus:border-indigo-500/50 focus:outline-none"
                >
                  <option value="all">All Agents</option>
                  {distinctAgents.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>

              <div className="rounded-xl border border-border bg-surface overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border bg-elevated/60 text-zinc-400">
                    <tr>
                      <th className="px-4 py-3 font-medium">Session</th>
                      <th className="px-4 py-3 font-medium">Agent &amp; Project</th>
                      <th className="px-4 py-3 font-medium">Calls</th>
                      <th className="px-4 py-3 font-medium">Blocked</th>
                      <th className="px-4 py-3 font-medium">Loops</th>
                      <th className="px-4 py-3 font-medium">Est. Cost</th>
                      <th className="px-4 py-3 font-medium">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredSessions.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-10 text-center text-zinc-500">
                          No matching sessions found.
                        </td>
                      </tr>
                    ) : (
                      filteredSessions.map((s) => {
                        const displayTitle = getSessionDisplayTitle(s);
                        const projectBadge = getProjectBadgeName(s.workspace_path);
                        const tooltip = getSessionTooltip(s);
                        return (
                          <tr
                            key={s.id}
                            title={tooltip}
                            onClick={() =>
                              setSelectedSessionId(selectedSessionId === s.id ? null : s.id)
                            }
                            className={`cursor-pointer transition-colors hover:bg-elevated/50 ${
                              selectedSessionId === s.id ? 'bg-indigo-500/10' : ''
                            }`}
                          >
                            <td className="px-4 py-3 max-w-[320px]">
                              <div
                                dir="auto"
                                className={`text-zinc-100 truncate ${
                                  s.title ? 'font-medium' : 'font-mono'
                                }`}
                              >
                                {displayTitle}
                              </div>
                              {s.title && (
                                <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                                  #{getShortSessionId(s.id)}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded bg-elevated px-2 py-0.5 font-mono text-[10px] uppercase text-zinc-300 border border-border">
                                  {s.agent}
                                </span>
                                <span
                                  title={s.workspace_path}
                                  className="rounded bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-300 border border-indigo-500/25 max-w-[140px] truncate"
                                >
                                  {projectBadge}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-3 font-mono text-zinc-300">
                              <span>{s.total_calls}</span>
                              {(s.extra_calls ?? 0) > 0 && (
                                <span className="ml-1 text-[10px] text-emerald-400">
                                  (+{s.extra_calls})
                                </span>
                              )}
                              {s.status === 'budget_exceeded' && (
                                <span className="ml-1.5 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300 border border-rose-500/30">
                                  CAPPED
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 font-mono text-rose-300">{s.blocked_calls}</td>
                            <td className="px-4 py-3 font-mono text-amber-300">{s.loop_alerts}</td>
                            <td className="px-4 py-3 font-mono text-zinc-200">
                              ${s.estimated_cost_usd.toFixed(4)} / ${s.budget_limit_usd.toFixed(2)}
                            </td>
                            <td className="px-4 py-3 text-zinc-500">{timeAgo(s.updated_at)}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {selectedSessionId && (() => {
                const selectedSession = sessions.find((s) => s.id === selectedSessionId);
                return (
                  <div className="rounded-xl border border-border bg-surface p-5">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3
                        className="text-sm font-semibold text-zinc-100 flex flex-wrap items-center gap-2"
                        title={selectedSession ? getSessionTooltip(selectedSession) : selectedSessionId}
                      >
                        <span>Tool Timeline:</span>
                        <span dir="auto" className="text-indigo-300">
                          {selectedSession ? getSessionDisplayTitle(selectedSession) : selectedSessionId}
                        </span>
                        {selectedSession && (
                          <span className="font-mono text-xs font-normal text-zinc-500">
                            (#{getShortSessionId(selectedSession.id)})
                          </span>
                        )}
                      </h3>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => handleExtendSession(selectedSessionId, { addCalls: 100 })}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                        title="Add 100 extra tool calls to this session's turn limit"
                      >
                        <PlusCircle className="h-3 w-3" />
                        +100 Calls
                      </button>
                      <button
                        onClick={() => handleExtendSession(selectedSessionId, { addBudgetUsd: 5 })}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                        title="Add $5.00 extra budget allowance to this session"
                      >
                        <PlusCircle className="h-3 w-3" />
                        +$5 Budget
                      </button>
                      <a
                        href={api.getSessionExportUrl(selectedSessionId, 'md')}
                        download
                        className="rounded-md border border-border bg-elevated px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:text-zinc-100"
                      >
                        Export MD
                      </a>
                      <a
                        href={api.getSessionExportUrl(selectedSessionId, 'json')}
                        download
                        className="rounded-md border border-border bg-elevated px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:text-zinc-100"
                      >
                        Export JSON
                      </a>
                      <button
                        onClick={() => setSelectedSessionId(null)}
                        className="text-xs text-zinc-400 hover:text-zinc-200 ml-2"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                  {ruleToast && (
                    <div className="mb-3 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-200">
                      {ruleToast}
                    </div>
                  )}
                  <div className="space-y-2 max-h-96 overflow-y-auto">
                    {sessionEvents.map((ev) => (
                      <div
                        key={ev.id}
                        className="flex items-start justify-between gap-4 rounded-lg border border-border bg-elevated/40 px-3.5 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <DecisionBadge decision={ev.decision} />
                            <span className="font-mono text-zinc-400">{ev.tool_name}</span>
                            {ev.is_error === 1 && (
                              <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-mono text-rose-300">
                                ERROR
                              </span>
                            )}
                          </div>
                          <div className="mt-1 font-mono text-zinc-200 truncate">{ev.target}</div>
                          {ev.reason && <div className="mt-1 text-zinc-400">{ev.reason}</div>}
                        </div>
                        <div className="flex flex-col items-end gap-1.5 font-mono text-[11px] text-zinc-500 shrink-0">
                          <div>{ev.latency_ms}ms</div>
                          <div>{timeAgo(ev.created_at)}</div>
                          {ev.decision === 'block' && ev.target && (
                            <button
                              onClick={() => handleAllowOnceFromEvent(ev)}
                              className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                              title="Grant a 5-minute single-use lease for this action"
                            >
                              Allow Once (5m)
                            </button>
                          )}
                          {ev.decision !== 'block' && ev.target && (
                            <button
                              onClick={() => handleCreateRuleFromEvent(ev)}
                              className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
                              title="Add a block rule for this target to hookguard.yaml"
                            >
                              + Block Rule
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                );
              })()}
            </div>
          )}

          {tab === 'alerts' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
                  <input
                    type="text"
                    value={alertSearch}
                    onChange={(e) => setAlertSearch(e.target.value)}
                    placeholder="Search alert message, rule ID, or session..."
                    className="w-full rounded-lg border border-border bg-surface pl-8 pr-3 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
                  />
                </div>
                <select
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  aria-label="Filter alerts by project"
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-zinc-300 focus:border-indigo-500/50 focus:outline-none"
                >
                  <option value="all">All Projects</option>
                  {distinctProjects.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <select
                  value={agentFilter}
                  onChange={(e) => setAgentFilter(e.target.value)}
                  aria-label="Filter alerts by agent"
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-zinc-300 focus:border-indigo-500/50 focus:outline-none"
                >
                  <option value="all">All Agents</option>
                  {distinctAgents.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {[
                  'all',
                  'security_block',
                  'security_warn',
                  'secret_dlp',
                  'workspace_jail',
                  'output_secret_leak',
                  'prompt_injection',
                  'token_spike',
                  'token_misuse',
                  'loop_detected',
                  'file_thrash',
                  'budget_warn',
                  'budget_exceeded',
                  'daily_budget_exceeded',
                  'project_budget_exceeded',
                  'turn_limit_warn',
                  'turn_limit_exceeded',
                  'concurrency_limit',
                  'bloat_detected',
                ].map(
                  (type) => (
                    <button
                      key={type}
                      onClick={() => setAlertFilter(type)}
                      className={`rounded-md px-3 py-1.5 text-xs font-mono transition-colors border ${
                        alertFilter === type
                          ? 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40'
                          : 'bg-surface text-zinc-400 border-border hover:text-zinc-200'
                      }`}
                    >
                      {type}
                    </button>
                  ),
                )}
              </div>

              <div className="rounded-xl border border-border bg-surface overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-border bg-elevated/60 text-zinc-400">
                    <tr>
                      <th className="px-4 py-3 font-medium">Severity</th>
                      <th className="px-4 py-3 font-medium">Type</th>
                      <th className="px-4 py-3 font-medium">Message</th>
                      <th className="px-4 py-3 font-medium">Rule</th>
                      <th className="px-4 py-3 font-medium">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredAlerts.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-zinc-500">
                          No matching alerts recorded.
                        </td>
                      </tr>
                    ) : (
                      filteredAlerts.map((a) => (
                        <tr key={a.id} className="hover:bg-elevated/40">
                          <td className="px-4 py-3">
                            <SeverityBadge severity={a.severity} />
                          </td>
                          <td className="px-4 py-3 font-mono text-zinc-300">{a.type}</td>
                          <td className="px-4 py-3 text-zinc-200 max-w-md">{a.message}</td>
                          <td className="px-4 py-3 font-mono text-zinc-500">{a.rule_id ?? '-'}</td>
                          <td className="px-4 py-3 text-zinc-500 whitespace-nowrap">
                            {timeAgo(a.created_at)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'rules' && (
            <RulesEditor
              onSaved={loadAll}
              externalMtimeMs={overview?.configMtimeMs}
              externalConfigPath={overview?.configPath}
            />
          )}
        </div>
      </main>
    </div>
  );
};

function StatCard({
  label,
  value,
  sub,
  icon,
}: {
  label: string;
  value: string;
  sub: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-surface p-5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-zinc-400">{label}</span>
        {icon}
      </div>
      <div className="mt-3 text-2xl font-semibold tracking-tight font-mono text-zinc-100">
        {value}
      </div>
      <div className="mt-1 text-xs text-zinc-500">{sub}</div>
    </div>
  );
}

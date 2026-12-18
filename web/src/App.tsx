import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  DollarSign,
  Eye,
  FileCode2,
  Gauge,
  HelpCircle,
  KeyRound,
  LayoutDashboard,
  PlusCircle,
  RefreshCw,
  Repeat,
  Search,
  ShieldAlert,
  ShieldCheck,
  Stethoscope,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  getProjectBadgeName,
  getSessionDisplayTitle,
  getSessionTooltip,
  getShortSessionId,
  isSubagentSession,
  type AlertRecord,
  type AllowOnceGrantRecord,
  type DoctorReport,
  type OverviewResponse,
  type ProjectRollup,
  type SessionRecord,
  type ToolEventRecord,
} from './api/client';
import { BudgetChart } from './components/BudgetChart';
import { GuideDrawer } from './components/GuideDrawer';
import { PaginationBar } from './components/PaginationBar';
import { RulesEditor } from './components/RulesEditor';
import { SessionDrawer } from './components/SessionDrawer';

type Tab = 'overview' | 'sessions' | 'alerts' | 'rules' | 'system';
type ToastTone = 'info' | 'success' | 'error';

interface ToastState {
  message: string;
  tone: ToastTone;
}

function timeAgo(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

function formatCountdown(expiresAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((expiresAt - nowMs) / 1000));
  if (diffSec <= 0) return 'expired';
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 * 1024 > 0 ? bytes / (1024 * 1024) : 0).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatActiveContext(tokens?: number): string {
  if (!tokens || tokens <= 0) return '-';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M ctx`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K ctx`;
  return `${tokens} ctx`;
}

function SeverityBadge({ severity }: { severity: string }) {
  const styles =
    severity === 'critical'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : severity === 'warn'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-sky-500/15 text-sky-300 border-sky-500/30';

  return (
    <span
      className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-mono uppercase border ${styles}`}
    >
      {severity}
    </span>
  );
}

export const App: React.FC = () => {
  const initialTab = (() => {
    const param = new URLSearchParams(window.location.search).get('tab');
    if (
      param === 'overview' ||
      param === 'sessions' ||
      param === 'alerts' ||
      param === 'rules' ||
      param === 'system'
    ) {
      return param;
    }
    return 'overview';
  })();

  const [tab, setTab] = useState<Tab>(initialTab);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [topSessions, setTopSessions] = useState<SessionRecord[]>([]);
  const [blockedEvents, setBlockedEvents] = useState<ToolEventRecord[]>([]);
  const [allowOnceGrants, setAllowOnceGrants] = useState<AllowOnceGrantRecord[]>([]);
  const [totalAlertsBadge, setTotalAlertsBadge] = useState<number>(0);

  // Overview Projects pagination
  const [projects, setProjects] = useState<ProjectRollup[]>([]);
  const [projectsTotal, setProjectsTotal] = useState(0);
  const [projectsLimit, setProjectsLimit] = useState(10);
  const [projectsOffset, setProjectsOffset] = useState(0);

  // Sessions server-side pagination & filters
  const [sessionsPage, setSessionsPage] = useState<SessionRecord[]>([]);
  const [sessionsTotal, setSessionsTotal] = useState(0);
  const [sessionsLimit, setSessionsLimit] = useState(15);
  const [sessionsOffset, setSessionsOffset] = useState(0);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionSearch, setSessionSearch] = useState('');
  const [debouncedSessionSearch, setDebouncedSessionSearch] = useState('');
  const [sessionStatusFilter, setSessionStatusFilter] = useState('all');
  const [distinctProjects, setDistinctProjects] = useState<string[]>([]);
  const [distinctAgents, setDistinctAgents] = useState<string[]>([]);

  // Shared project / agent filters
  const [projectFilter, setProjectFilter] = useState('all');
  const [agentFilter, setAgentFilter] = useState('all');

  // Alerts server-side pagination & filters
  const [alertsPage, setAlertsPage] = useState<AlertRecord[]>([]);
  const [alertsTotal, setAlertsTotal] = useState(0);
  const [alertsLimit, setAlertsLimit] = useState(20);
  const [alertsOffset, setAlertsOffset] = useState(0);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertTypeCounts, setAlertTypeCounts] = useState<Record<string, number>>({});
  const [alertFilter, setAlertFilter] = useState('all');
  const [alertSeverityFilter, setAlertSeverityFilter] = useState('all');
  const [alertSearch, setAlertSearch] = useState('');
  const [debouncedAlertSearch, setDebouncedAlertSearch] = useState('');

  // Slide-over Session Drawer & Quick Guide Drawer
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);

  // System & Doctor state
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [doctorLoading, setDoctorLoading] = useState(false);
  const [pendingPruneDays, setPendingPruneDays] = useState<number | null>(null);
  const [pruning, setPruning] = useState(false);

  // Manual Allow-Once Grant form
  const [showGrantForm, setShowGrantForm] = useState(false);
  const [grantActionType, setGrantActionType] = useState<'shell' | 'file_read' | 'file_write' | 'mcp'>('shell');
  const [grantTarget, setGrantTarget] = useState('');
  const [grantTtlSeconds, setGrantTtlSeconds] = useState(300);
  const [granting, setGranting] = useState(false);

  // Live stream & toast
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [sseConnected, setSseConnected] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [loading, setLoading] = useState(false);
  const [togglingMode, setTogglingMode] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string, tone: ToastTone = 'info') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, tone });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 4500);
  }, []);

  // Debounce session search
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSessionSearch(sessionSearch.trim());
      setSessionsOffset(0);
    }, 250);
    return () => clearTimeout(t);
  }, [sessionSearch]);

  // Debounce alert search
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedAlertSearch(alertSearch.trim());
      setAlertsOffset(0);
    }, 250);
    return () => clearTimeout(t);
  }, [alertSearch]);

  // Live 1s countdown only while active allow-once leases exist
  useEffect(() => {
    if (allowOnceGrants.length === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [allowOnceGrants.length]);

  const loadOverviewData = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, topSess, blk, grantsRes, alMeta] = await Promise.all([
        api.getOverview(),
        api.getSessions({ limit: 15, offset: 0 }),
        api.getEvents({ decision: 'block', limit: 12, offset: 0 }),
        api.listAllowOnce(),
        api.getAlerts({ limit: 1, offset: 0 }),
      ]);
      setOverview(ov);
      setTopSessions(topSess.sessions);
      if (topSess.distinctProjects) setDistinctProjects(topSess.distinctProjects);
      if (topSess.distinctAgents) setDistinctAgents(topSess.distinctAgents);
      setBlockedEvents(blk.events);
      setAllowOnceGrants(grantsRes.grants);
      setTotalAlertsBadge(alMeta.total ?? 0);
      setRefreshTick((n) => n + 1);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverviewData();
  }, [loadOverviewData]);

  // Global '?' shortcut to toggle the Quick Guide drawer when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || el?.isContentEditable) {
        return;
      }
      e.preventDefault();
      setShowGuide((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Paginated Projects fetch on Overview tab
  useEffect(() => {
    if (tab !== 'overview') return;
    api
      .getProjects({ limit: projectsLimit, offset: projectsOffset })
      .then((res) => {
        setProjects(res.projects);
        setProjectsTotal(res.total ?? res.projects.length);
      })
      .catch(() => {});
  }, [tab, projectsLimit, projectsOffset, refreshTick]);

  // Server-side Paginated Sessions fetch
  useEffect(() => {
    if (tab !== 'sessions') return;
    setSessionsLoading(true);
    api
      .getSessions({
        limit: sessionsLimit,
        offset: sessionsOffset,
        search: debouncedSessionSearch || undefined,
        project: projectFilter,
        agent: agentFilter,
        status: sessionStatusFilter,
      })
      .then((res) => {
        setSessionsPage(res.sessions);
        setSessionsTotal(res.total ?? res.sessions.length);
        if (res.distinctProjects) setDistinctProjects(res.distinctProjects);
        if (res.distinctAgents) setDistinctAgents(res.distinctAgents);
      })
      .catch(() => {})
      .finally(() => setSessionsLoading(false));
  }, [
    tab,
    sessionsLimit,
    sessionsOffset,
    debouncedSessionSearch,
    projectFilter,
    agentFilter,
    sessionStatusFilter,
    refreshTick,
  ]);

  // Server-side Paginated Alerts fetch
  useEffect(() => {
    if (tab !== 'alerts') return;
    setAlertsLoading(true);
    api
      .getAlerts({
        limit: alertsLimit,
        offset: alertsOffset,
        type: alertFilter,
        severity: alertSeverityFilter,
        search: debouncedAlertSearch || undefined,
        project: projectFilter,
        agent: agentFilter,
      })
      .then((res) => {
        setAlertsPage(res.alerts);
        setAlertsTotal(res.total ?? res.alerts.length);
        if (res.typeCounts) setAlertTypeCounts(res.typeCounts);
      })
      .catch(() => {})
      .finally(() => setAlertsLoading(false));
  }, [
    tab,
    alertsLimit,
    alertsOffset,
    alertFilter,
    alertSeverityFilter,
    debouncedAlertSearch,
    projectFilter,
    agentFilter,
    refreshTick,
  ]);

  // Doctor diagnostics fetch on System tab
  const loadDoctor = useCallback(async () => {
    setDoctorLoading(true);
    try {
      const rep = await api.getDoctor();
      setDoctor(rep);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to run diagnostics', 'error');
    } finally {
      setDoctorLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (tab === 'system') {
      void loadDoctor();
    }
  }, [tab, loadDoctor]);

  // Live SSE Stream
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
            totalAlerts?: number;
            alertTypeCounts?: Record<string, number>;
            blockedEvents: ToolEventRecord[];
            allowOnceGrants?: AllowOnceGrantRecord[];
          };
          setOverview(data.overview);
          setTopSessions(data.sessions);
          setBlockedEvents(data.blockedEvents);
          if (data.allowOnceGrants) setAllowOnceGrants(data.allowOnceGrants);
          setTotalAlertsBadge(data.totalAlerts ?? data.alerts.length);
          setRefreshTick((n) => n + 1);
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

    const id = setInterval(() => void loadOverviewData(), 5000);
    return () => clearInterval(id);
  }, [autoRefresh, loadOverviewData]);

  const handleToggleMode = async () => {
    if (!overview || togglingMode) return;
    const nextMode = overview.mode === 'enforce' ? 'audit' : 'enforce';
    setTogglingMode(true);
    try {
      const res = await api.patchConfig({ mode: nextMode });
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              mode: res.parsed.mode,
              configPath: res.configPath,
              configMtimeMs: res.mtimeMs,
            }
          : prev,
      );
      setRefreshTick((n) => n + 1);
      showToast(`Switched HookGuard mode to ${nextMode.toUpperCase()}`, 'success');
    } catch (err) {
      showToast(
        `Failed to toggle mode: ${err instanceof Error ? err.message : 'Unknown error'}`,
        'error',
      );
    } finally {
      setTogglingMode(false);
    }
  };

  const handleCreateRuleFromEvent = useCallback(
    async (ev: ToolEventRecord) => {
      try {
        const res = await api.createRuleFromEvent({
          actionType: ev.action_type,
          target: ev.target,
        });
        setRefreshTick((n) => n + 1);
        showToast(`Added block rule "${res.rule.id}" to ${res.configPath}`, 'success');
      } catch (err) {
        showToast(
          `Failed to create rule: ${err instanceof Error ? err.message : 'Unknown error'}`,
          'error',
        );
      }
    },
    [showToast],
  );

  const handleAllowOnceTarget = useCallback(
    async (payload: {
      actionType: string;
      target: string;
      ruleId?: string | null;
      ttlSeconds?: number;
    }) => {
      try {
        const res = await api.createAllowOnce({
          actionType: payload.actionType,
          target: payload.target,
          ruleId: payload.ruleId,
          ttlSeconds: payload.ttlSeconds ?? 300,
        });
        setAllowOnceGrants((prev) => [res.grant, ...prev.filter((g) => g.id !== res.grant.id)]);
        setRefreshTick((n) => n + 1);
        showToast(
          `Granted one-time allow lease (#${res.grant.id}) for "${res.grant.target}"`,
          'success',
        );
      } catch (err) {
        showToast(
          `Failed to grant allow-once: ${err instanceof Error ? err.message : 'Unknown error'}`,
          'error',
        );
      }
    },
    [showToast],
  );

  const handleAllowOnceFromEvent = useCallback(
    async (ev: ToolEventRecord) => {
      await handleAllowOnceTarget({
        actionType: ev.action_type,
        target: ev.target,
        ruleId: ev.matched_rule_id,
        ttlSeconds: 300,
      });
    },
    [handleAllowOnceTarget],
  );

  const handleRevokeAllowOnce = useCallback(
    async (grantId: number) => {
      try {
        await api.revokeAllowOnce(grantId);
        setAllowOnceGrants((prev) => prev.filter((g) => g.id !== grantId));
        setRefreshTick((n) => n + 1);
        showToast(`Revoked allow-once lease #${grantId}`, 'info');
      } catch (err) {
        showToast(
          `Failed to revoke lease: ${err instanceof Error ? err.message : 'Unknown error'}`,
          'error',
        );
      }
    },
    [showToast],
  );

  const handleManualGrantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grantTarget.trim()) return;
    setGranting(true);
    try {
      await handleAllowOnceTarget({
        actionType: grantActionType,
        target: grantTarget.trim(),
        ttlSeconds: grantTtlSeconds,
      });
      setGrantTarget('');
      setShowGrantForm(false);
    } finally {
      setGranting(false);
    }
  };

  const handleExtendSession = useCallback(
    async (
      sessionId: string,
      payload: { addCalls?: number; addBudgetUsd?: number },
    ): Promise<SessionRecord | null> => {
      try {
        const res = await api.extendSession(sessionId, payload);
        setTopSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
        setSessionsPage((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
        setRefreshTick((n) => n + 1);
        const parts: string[] = [];
        if (payload.addCalls) parts.push(`+${payload.addCalls} calls`);
        if (payload.addBudgetUsd) parts.push(`+$${payload.addBudgetUsd.toFixed(2)}`);
        showToast(
          `Extended session #${getShortSessionId(sessionId)} (${parts.join(', ')})`,
          'success',
        );
        return res.session;
      } catch (err) {
        showToast(
          `Failed to extend session: ${err instanceof Error ? err.message : 'Unknown error'}`,
          'error',
        );
        return null;
      }
    },
    [showToast],
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      try {
        await api.deleteSession(sessionId);
        setTopSessions((prev) => prev.filter((s) => s.id !== sessionId));
        setSessionsPage((prev) => prev.filter((s) => s.id !== sessionId));
        setRefreshTick((n) => n + 1);
        showToast(`Deleted session #${getShortSessionId(sessionId)}`, 'info');
      } catch (err) {
        showToast(
          `Failed to delete session: ${err instanceof Error ? err.message : 'Unknown error'}`,
          'error',
        );
      }
    },
    [showToast],
  );

  const handleConfirmPrune = async (days: number) => {
    setPruning(true);
    try {
      const res = await api.pruneRecords(days);
      setPendingPruneDays(null);
      setRefreshTick((n) => n + 1);
      await loadDoctor();
      showToast(
        `Pruned records older than ${days}d (${res.deletedSessions} sessions, ${res.deletedEvents} events, ${res.deletedAlerts} alerts)`,
        'success',
      );
    } catch (err) {
      showToast(
        `Failed to prune telemetry: ${err instanceof Error ? err.message : 'Unknown error'}`,
        'error',
      );
    } finally {
      setPruning(false);
    }
  };

  const selectedSessionSnapshot = useMemo(() => {
    if (!selectedSessionId) return null;
    return (
      sessionsPage.find((s) => s.id === selectedSessionId) ??
      topSessions.find((s) => s.id === selectedSessionId) ??
      null
    );
  }, [selectedSessionId, sessionsPage, topSessions]);

  const dynamicAlertTypes = useMemo(() => {
    const entries = Object.entries(alertTypeCounts)
      .filter(([t, cnt]) => cnt > 0 || t === alertFilter)
      .sort((a, b) => b[1] - a[1]);
    const totalMatchingAllTypes = Object.values(alertTypeCounts).reduce((acc, n) => acc + n, 0);
    return { entries, totalMatchingAllTypes };
  }, [alertTypeCounts, alertFilter]);

  const activeAllowOnceVisible = useMemo(
    () => allowOnceGrants.filter((g) => g.expires_at > nowMs),
    [allowOnceGrants, nowMs],
  );

  const maxCallsCap = overview?.maxCallsPerSession ?? null;

  const navItems: Array<{ id: Tab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
    {
      id: 'sessions',
      label: 'Sessions',
      icon: <Terminal className="h-4 w-4" />,
      badge: overview?.overview.totalSessions,
    },
    {
      id: 'alerts',
      label: 'Alerts & Loops',
      icon: <ShieldAlert className="h-4 w-4" />,
      badge: totalAlertsBadge > 0 ? totalAlertsBadge : undefined,
    },
    { id: 'rules', label: 'Rules (YAML)', icon: <FileCode2 className="h-4 w-4" /> },
    {
      id: 'system',
      label: 'System & Doctor',
      icon: <Stethoscope className="h-4 w-4" />,
      badge: activeAllowOnceVisible.length > 0 ? activeAllowOnceVisible.length : undefined,
    },
  ];

  const dailyLimit = overview?.dailyLimitUsd ?? null;
  const dailySpent = overview?.dailySpentUsd ?? 0;
  const dailyPct = dailyLimit && dailyLimit > 0 ? Math.min(100, (dailySpent / dailyLimit) * 100) : null;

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
              <div className="text-[11px] text-zinc-500">Local Control Center</div>
            </div>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-elevated text-zinc-100 border border-border'
                      : 'text-zinc-400 hover:bg-elevated/50 hover:text-zinc-200 border border-transparent'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={`ml-auto rounded-full px-1.5 py-0.5 text-[10px] font-mono ${
                        item.id === 'alerts'
                          ? 'bg-rose-500/20 text-rose-300'
                          : item.id === 'system'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-elevated text-zinc-400'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2.5 border-t border-border pt-4 px-2 text-[11px] text-zinc-500">
          <div className="flex items-center justify-between">
            <span>Mode (Click)</span>
            <button
              type="button"
              disabled={togglingMode || !overview}
              onClick={() => void handleToggleMode()}
              title="Click to switch between ENFORCE and AUDIT mode"
              className={`font-mono uppercase px-2 py-0.5 rounded text-[10px] border transition-colors cursor-pointer disabled:opacity-50 ${
                overview?.mode === 'enforce'
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
                  : 'bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20'
              }`}
            >
              {overview?.mode ?? 'enforce'}
            </button>
          </div>
          {maxCallsCap && (
            <div className="flex items-center justify-between">
              <span>Turn Cap</span>
              <span className="font-mono text-zinc-300">{maxCallsCap} calls</span>
            </div>
          )}
          <div className="flex items-center justify-between pt-1">
            <span>Avg Overhead</span>
            <span className="font-mono text-zinc-300">
              {overview?.overview.avgLatencyMs ?? 0}ms
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowGuide(true)}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1.5 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20 transition-colors"
            title="Open Interactive Quick Guide (?)"
          >
            <HelpCircle className="h-3.5 w-3.5" />
            <span>? Guide</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto">
        <header className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-canvas/85 backdrop-blur px-8 py-4">
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-100 capitalize">
              {tab === 'rules'
                ? 'Rules & Configuration'
                : tab === 'alerts'
                  ? 'Alerts & Loop Detection'
                  : tab === 'system'
                    ? 'System Health, Leases & Storage'
                    : tab}
            </h1>
            <p className="text-xs text-zinc-500">
              SQLite: <span className="font-mono">{overview?.dbPath ?? '~/.hookguard/data.db'}</span>
              {overview?.configPath && (
                <span className="ml-3">
                  Config: <span className="font-mono">{overview.configPath}</span>
                </span>
              )}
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
              type="button"
              onClick={() => void loadOverviewData()}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-elevated transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setShowGuide(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/35 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20 transition-colors"
              title="Open Interactive Quick Guide (shortcut: ?)"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              ? Guide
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
                  value={(overview?.overview.totalCalls ?? 0).toLocaleString('en-US')}
                  sub={`${overview?.overview.totalSessions ?? 0} sessions (${
                    overview?.overview.activeSessions ?? 0
                  } active)`}
                  icon={<Activity className="h-4 w-4 text-indigo-400" />}
                />
                <StatCard
                  label="Blocked Actions"
                  value={(overview?.overview.blockedCalls ?? 0).toLocaleString('en-US')}
                  sub={`${overview?.overview.warnedCalls ?? 0} warnings issued`}
                  icon={<ShieldAlert className="h-4 w-4 text-rose-400" />}
                />
                <StatCard
                  label="Loop Alerts"
                  value={(overview?.overview.loopAlerts ?? 0).toLocaleString('en-US')}
                  sub="Thrashing & failed retries"
                  icon={<Repeat className="h-4 w-4 text-amber-400" />}
                />
                <div className="rounded-xl border border-border bg-surface p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-400">Today &amp; Total Spend</span>
                    <DollarSign className="h-4 w-4 text-emerald-400" />
                  </div>
                  <div className="mt-3 text-2xl font-semibold tracking-tight font-mono text-zinc-100">
                    ${(overview?.overview.totalCostUsd ?? 0).toFixed(4)}
                  </div>
                  {dailyLimit && dailyPct !== null ? (
                    <div className="mt-1.5 space-y-1">
                      <div className="flex items-center justify-between font-mono text-[11px] text-zinc-400">
                        <span>Today: ${dailySpent.toFixed(2)}</span>
                        <span>Cap: ${dailyLimit.toFixed(2)}</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-900">
                        <div
                          className={`h-full rounded-full ${
                            dailyPct >= 100
                              ? 'bg-rose-500'
                              : dailyPct >= 80
                                ? 'bg-amber-400'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${Math.max(dailyPct, 2)}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="mt-1 text-xs text-zinc-500">
                      Today: ${dailySpent.toFixed(4)} · {overview?.overview.avgLatencyMs ?? 0}ms avg
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* Session Budget Chart */}
                <section className="rounded-xl border border-border bg-surface p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">
                        Session Budget &amp; Call Quotas
                      </h2>
                      <p className="text-xs text-zinc-500">
                        Click any session to inspect or extend inline when approaching cap
                      </p>
                    </div>
                    <Gauge className="h-4 w-4 text-zinc-500" />
                  </div>
                  <BudgetChart
                    sessions={topSessions}
                    maxCallsPerSession={maxCallsCap}
                    contextAdvisor={overview?.contextAdvisor}
                    onSelectSession={setSelectedSessionId}
                    onExtendSession={(sid, payload) => void handleExtendSession(sid, payload)}
                  />
                </section>

                {/* Recent Blocked Calls */}
                <section className="rounded-xl border border-border bg-surface p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">Recent Blocked Actions</h2>
                      <p className="text-xs text-zinc-500">
                        Stopped before execution — unblock or extend with 1 click
                      </p>
                    </div>
                    <AlertTriangle className="h-4 w-4 text-rose-400" />
                  </div>
                  {blockedEvents.length === 0 ? (
                    <div className="flex h-48 items-center justify-center rounded-lg border border-dashed border-border text-sm text-zinc-500">
                      No blocked actions recorded.
                    </div>
                  ) : (
                    <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                      {blockedEvents.slice(0, 8).map((ev) => {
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
                            className="rounded-lg border border-border bg-elevated/50 p-3 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className="font-mono font-medium text-rose-300 truncate"
                                title={ev.target}
                              >
                                {ev.target || ev.tool_name}
                              </span>
                              <span className="text-[11px] text-zinc-500 shrink-0">
                                {timeAgo(ev.created_at)}
                              </span>
                            </div>
                            <div className="mt-1 text-zinc-400 line-clamp-2">{ev.reason}</div>
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-zinc-500">
                              <div className="flex items-center gap-2">
                                <span>rule: {ev.matched_rule_id ?? 'guard'}</span>
                                <span>•</span>
                                <button
                                  type="button"
                                  onClick={() => setSelectedSessionId(ev.session_id)}
                                  className="text-indigo-300 hover:underline"
                                  title="Inspect session timeline"
                                >
                                  #{getShortSessionId(ev.session_id)}
                                </button>
                              </div>

                              <div className="flex items-center gap-1.5">
                                {isTurnBlock ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleExtendSession(ev.session_id, { addCalls: 100 })
                                    }
                                    className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                  >
                                    +100 Calls
                                  </button>
                                ) : isBudgetBlock ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleExtendSession(ev.session_id, { addBudgetUsd: 5 })
                                    }
                                    className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                  >
                                    +$5 Budget
                                  </button>
                                ) : (
                                  ev.target && (
                                    <button
                                      type="button"
                                      onClick={() => void handleAllowOnceFromEvent(ev)}
                                      className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                      title="Grant a 5-minute single-use lease for the next retry"
                                    >
                                      Allow Once (5m)
                                    </button>
                                  )
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>

              {/* Active Allow-Once Leases Strip (always visible when active leases exist) */}
              {activeAllowOnceVisible.length > 0 && (
                <section className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-emerald-200">
                      <KeyRound className="h-4 w-4 text-emerald-400" />
                      <span>Active Allow-Once Leases ({activeAllowOnceVisible.length})</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTab('system')}
                      className="text-[11px] text-emerald-300 hover:underline"
                    >
                      Manage all →
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {activeAllowOnceVisible.map((g) => (
                      <div
                        key={g.id}
                        className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-surface px-3 py-1.5 text-xs"
                      >
                        <span className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-400">
                          {g.action_type}
                        </span>
                        <span
                          className="font-mono text-zinc-200 max-w-[260px] truncate"
                          title={g.target}
                        >
                          {g.target}
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-300">
                          <Clock className="h-3 w-3" />
                          {formatCountdown(g.expires_at, nowMs)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleRevokeAllowOnce(g.id)}
                          className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
                        >
                          Revoke
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Paginated Projects & Parallel Lanes */}
              {projectsTotal > 0 && (
                <section className="rounded-xl border border-border bg-surface overflow-hidden">
                  <div className="p-5 pb-3 flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">
                        Projects &amp; Parallel Lanes
                      </h2>
                      <p className="text-xs text-zinc-500">
                        Click a project row to filter its sessions
                      </p>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-y border-border bg-elevated/40 text-zinc-400">
                        <tr>
                          <th className="px-5 py-2.5 font-medium">Project</th>
                          <th className="px-3 py-2.5 font-medium">Lanes</th>
                          <th className="px-3 py-2.5 font-medium">Calls</th>
                          <th className="px-3 py-2.5 font-medium">Blocked</th>
                          <th className="px-3 py-2.5 font-medium">Cached Tokens</th>
                          <th className="px-3 py-2.5 font-medium">Total Spend</th>
                          <th className="px-5 py-2.5 font-medium text-right">Updated</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {projects.map((p) => {
                          const label = getProjectBadgeName(p.projectId);
                          return (
                            <tr
                              key={p.projectId}
                              onClick={() => {
                                setProjectFilter(label);
                                setSessionsOffset(0);
                                setTab('sessions');
                              }}
                              className="cursor-pointer hover:bg-elevated/40 transition-colors"
                            >
                              <td className="px-5 py-2.5 font-mono text-zinc-200" title={p.projectId}>
                                {label}
                              </td>
                              <td className="px-3 py-2.5 font-mono text-indigo-300">
                                {p.laneCount}
                              </td>
                              <td className="px-3 py-2.5 font-mono text-zinc-300">
                                {p.totalCalls}
                              </td>
                              <td className="px-3 py-2.5 font-mono text-rose-300">
                                {p.blockedCalls}
                              </td>
                              <td className="px-3 py-2.5 font-mono text-zinc-400">
                                {p.estimatedCachedTokens > 0
                                  ? `${(p.estimatedCachedTokens / 1000).toFixed(1)}k`
                                  : '-'}
                              </td>
                              <td className="px-3 py-2.5 font-mono text-emerald-300">
                                ${p.totalCostUsd.toFixed(4)}
                              </td>
                              <td className="px-5 py-2.5 text-right text-zinc-500">
                                {timeAgo(p.lastUpdatedAt)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    total={projectsTotal}
                    limit={projectsLimit}
                    offset={projectsOffset}
                    itemLabel="projects"
                    pageSizeOptions={[10, 20, 50]}
                    onPageChange={setProjectsOffset}
                    onPageSizeChange={(nextLim) => {
                      setProjectsLimit(nextLim);
                      setProjectsOffset(0);
                    }}
                  />
                </section>
              )}
            </>
          )}

          {tab === 'sessions' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
                  <input
                    type="text"
                    value={sessionSearch}
                    onChange={(e) => setSessionSearch(e.target.value)}
                    placeholder="Search session title, ID, model, or workspace..."
                    className="w-full rounded-lg border border-border bg-surface pl-8 pr-3 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
                  />
                </div>
                <select
                  value={projectFilter}
                  onChange={(e) => {
                    setProjectFilter(e.target.value);
                    setSessionsOffset(0);
                  }}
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
                  onChange={(e) => {
                    setAgentFilter(e.target.value);
                    setSessionsOffset(0);
                  }}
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
                <select
                  value={sessionStatusFilter}
                  onChange={(e) => {
                    setSessionStatusFilter(e.target.value);
                    setSessionsOffset(0);
                  }}
                  aria-label="Filter by status"
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-zinc-300 focus:border-indigo-500/50 focus:outline-none"
                >
                  <option value="all">All Statuses</option>
                  <option value="active">Active</option>
                  <option value="idle">Idle</option>
                  <option value="budget_warned">Warned (&ge;80%)</option>
                  <option value="budget_exceeded">Capped / Exceeded</option>
                </select>
              </div>

              <div className="rounded-xl border border-border bg-surface overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-elevated/60 text-zinc-400">
                      <tr>
                        <th className="px-4 py-3 font-medium">Session</th>
                        <th className="px-4 py-3 font-medium">Agent &amp; Project</th>
                        <th className="px-4 py-3 font-medium">Calls</th>
                        <th className="px-4 py-3 font-medium">Active Context</th>
                        <th className="px-4 py-3 font-medium">Blocked</th>
                        <th className="px-4 py-3 font-medium">Loops</th>
                        <th className="px-4 py-3 font-medium">Est. Cost</th>
                        <th className="px-4 py-3 font-medium">Updated</th>
                        <th className="px-4 py-3 font-medium text-right">Quick Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {sessionsPage.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="px-4 py-10 text-center text-zinc-500">
                            {sessionsLoading
                              ? 'Loading sessions...'
                              : 'No matching sessions found.'}
                          </td>
                        </tr>
                      ) : (
                        sessionsPage.map((s) => {
                          const displayTitle = getSessionDisplayTitle(s);
                          const projectBadge = getProjectBadgeName(
                            s.project_id ?? s.workspace_path,
                          );
                          const tooltip = getSessionTooltip(s);
                          const effectiveCap =
                            maxCallsCap && maxCallsCap > 0
                              ? maxCallsCap + (s.extra_calls ?? 0)
                              : null;

                          return (
                            <tr
                              key={s.id}
                              title={tooltip}
                              onClick={() => setSelectedSessionId(s.id)}
                              className={`cursor-pointer transition-colors hover:bg-elevated/50 ${
                                selectedSessionId === s.id ? 'bg-indigo-500/10' : ''
                              }`}
                            >
                              <td className="px-4 py-3 max-w-[290px]">
                                <div
                                  dir="auto"
                                  className={`text-zinc-100 truncate ${
                                    s.title ? 'font-medium' : 'font-mono'
                                  }`}
                                >
                                  {displayTitle}
                                </div>
                                <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] text-zinc-500">
                                  <span>#{getShortSessionId(s.id)}</span>
                                  {s.model_name && (
                                    <span className="truncate max-w-[140px] text-zinc-400">
                                      · {s.model_name}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-elevated px-2 py-0.5 font-mono text-[10px] uppercase text-zinc-300 border border-border">
                                    {s.agent}
                                  </span>
                                  <span
                                    title={s.project_id ?? s.workspace_path}
                                    className="rounded bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-300 border border-indigo-500/25 max-w-[130px] truncate"
                                  >
                                    {projectBadge}
                                  </span>
                                </div>
                              </td>
                              <td className="px-4 py-3 font-mono text-zinc-300 whitespace-nowrap">
                                <span>
                                  {s.total_calls}
                                  {effectiveCap ? ` / ${effectiveCap}` : ''}
                                </span>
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
                              <td className="px-4 py-3 whitespace-nowrap">
                                {(() => {
                                  const activeCtx = s.active_context_tokens ?? 0;
                                  const compactCnt = s.compact_count ?? 0;
                                  const isSubagent = isSubagentSession(s);
                                  const advisorEnabled = overview?.contextAdvisor?.enabled ?? true;
                                  const warnTok = overview?.contextAdvisor?.warnTokens ?? 140000;
                                  const critTok = overview?.contextAdvisor?.criticalTokens ?? 200000;
                                  const isCrit = advisorEnabled && !isSubagent && activeCtx >= critTok;
                                  const isWarn = advisorEnabled && !isSubagent && activeCtx >= warnTok;
                                  const isHeavySubagent = isSubagent && activeCtx >= critTok;
                                  return (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span
                                        className={`font-mono ${
                                          isCrit
                                            ? 'text-rose-300 font-medium'
                                            : isWarn
                                              ? 'text-amber-300 font-medium'
                                              : isHeavySubagent
                                                ? 'text-violet-300 font-medium'
                                                : 'text-zinc-300'
                                        }`}
                                      >
                                        {formatActiveContext(activeCtx)}
                                      </span>
                                      {isSubagent ? (
                                        <span
                                          title={
                                            isHeavySubagent
                                              ? `Ephemeral subagent context (~${Math.round(activeCtx / 1000)}K tokens). Subagents cannot run /compact interactively — HookGuard instructs heavy subagents to wrap up and return to the parent chat.`
                                              : 'Ephemeral subagent session (spawned by a parent chat; cannot run /compact interactively).'
                                          }
                                          className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] text-violet-300 border border-violet-500/30"
                                        >
                                          {isHeavySubagent ? 'Subagent · Ephemeral' : 'Subagent'}
                                        </span>
                                      ) : (
                                        (isCrit || isWarn) && (
                                          <span
                                            title={`Active context window (~${Math.round(activeCtx / 1000)}K tokens) exceeded ${isCrit ? 'critical' : 'warning'} threshold. Run /compact in chat to speed up replies.`}
                                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium border ${
                                              isCrit
                                                ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                                                : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                            }`}
                                          >
                                            ⚡ Needs /compact
                                          </span>
                                        )
                                      )}
                                      {compactCnt > 0 && (
                                        <span
                                          title={
                                            isSubagent
                                              ? `Agent runtime automatically checkpointed this subagent ${compactCnt} time${compactCnt === 1 ? '' : 's'}`
                                              : `Compacted ${compactCnt} time${compactCnt === 1 ? '' : 's'}`
                                          }
                                          className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 border border-sky-500/30"
                                        >
                                          {isSubagent
                                            ? `Auto-ckpt ×${compactCnt}`
                                            : `Compacted ×${compactCnt}`}
                                        </span>
                                      )}
                                    </div>
                                  );
                                })()}
                              </td>
                              <td className="px-4 py-3 font-mono text-rose-300">
                                {s.blocked_calls}
                              </td>
                              <td className="px-4 py-3 font-mono text-amber-300">
                                {s.loop_alerts}
                              </td>
                              <td className="px-4 py-3 font-mono text-zinc-200 whitespace-nowrap">
                                ${s.estimated_cost_usd.toFixed(4)} / ${s.budget_limit_usd.toFixed(2)}
                              </td>
                              <td className="px-4 py-3 text-zinc-500 whitespace-nowrap">
                                {timeAgo(s.updated_at)}
                              </td>
                              <td
                                className="px-4 py-3 text-right whitespace-nowrap"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleExtendSession(s.id, { addCalls: 100 })
                                    }
                                    className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                    title="Add +100 calls to this session"
                                  >
                                    +100c
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleExtendSession(s.id, { addBudgetUsd: 5 })
                                    }
                                    className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                    title="Add +$5.00 budget to this session"
                                  >
                                    +$5
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setSelectedSessionId(s.id)}
                                    className="inline-flex items-center gap-1 rounded border border-border bg-elevated px-2 py-0.5 text-[10px] text-zinc-300 hover:text-zinc-100"
                                    title="Open Session Drawer"
                                  >
                                    <Eye className="h-3 w-3" />
                                    Inspect
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <PaginationBar
                  total={sessionsTotal}
                  limit={sessionsLimit}
                  offset={sessionsOffset}
                  loading={sessionsLoading}
                  itemLabel="sessions"
                  pageSizeOptions={[15, 30, 50]}
                  onPageChange={setSessionsOffset}
                  onPageSizeChange={(nextLim) => {
                    setSessionsLimit(nextLim);
                    setSessionsOffset(0);
                  }}
                />
              </div>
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
                    placeholder="Search alert message, target, rule ID, or session..."
                    className="w-full rounded-lg border border-border bg-surface pl-8 pr-3 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
                  />
                </div>
                <select
                  value={alertSeverityFilter}
                  onChange={(e) => {
                    setAlertSeverityFilter(e.target.value);
                    setAlertsOffset(0);
                  }}
                  aria-label="Filter alerts by severity"
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-zinc-300 focus:border-indigo-500/50 focus:outline-none"
                >
                  <option value="all">All Severities</option>
                  <option value="critical">Critical</option>
                  <option value="warn">Warn</option>
                  <option value="info">Info</option>
                </select>
                <select
                  value={projectFilter}
                  onChange={(e) => {
                    setProjectFilter(e.target.value);
                    setAlertsOffset(0);
                  }}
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
                  onChange={(e) => {
                    setAgentFilter(e.target.value);
                    setAlertsOffset(0);
                  }}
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

              {/* Dynamic Non-Zero Type Chips */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAlertFilter('all');
                    setAlertsOffset(0);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-mono transition-colors border ${
                    alertFilter === 'all'
                      ? 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40'
                      : 'bg-surface text-zinc-400 border-border hover:text-zinc-200'
                  }`}
                >
                  <span>all</span>
                  <span className="rounded bg-elevated/80 px-1.5 py-0.2 text-[10px] text-zinc-300">
                    {dynamicAlertTypes.totalMatchingAllTypes}
                  </span>
                </button>
                {dynamicAlertTypes.entries.map(([type, count]) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => {
                      setAlertFilter(type);
                      setAlertsOffset(0);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-mono transition-colors border ${
                      alertFilter === type
                        ? 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40'
                        : 'bg-surface text-zinc-400 border-border hover:text-zinc-200'
                    }`}
                  >
                    <span>{type}</span>
                    <span className="rounded bg-elevated/80 px-1.5 py-0.2 text-[10px] text-zinc-300">
                      {count}
                    </span>
                  </button>
                ))}
              </div>

              <div className="rounded-xl border border-border bg-surface overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-elevated/60 text-zinc-400">
                      <tr>
                        <th className="px-4 py-3 font-medium">Severity</th>
                        <th className="px-4 py-3 font-medium">Type</th>
                        <th className="px-4 py-3 font-medium">Session &amp; Project</th>
                        <th className="px-4 py-3 font-medium">Message</th>
                        <th className="px-4 py-3 font-medium">Rule</th>
                        <th className="px-4 py-3 font-medium">Time</th>
                        <th className="px-4 py-3 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {alertsPage.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-10 text-center text-zinc-500">
                            {alertsLoading
                              ? 'Loading alerts...'
                              : 'No matching alerts recorded.'}
                          </td>
                        </tr>
                      ) : (
                        alertsPage.map((a) => {
                          const sessTitle =
                            a.session_title?.trim() || `#${getShortSessionId(a.session_id)}`;
                          const projBadge =
                            a.project_id || a.workspace_path
                              ? getProjectBadgeName(a.project_id ?? a.workspace_path)
                              : null;
                          const isTurnAlert =
                            a.type === 'turn_limit_warn' || a.type === 'turn_limit_exceeded';
                          const isBudgetAlert =
                            a.type === 'budget_warn' ||
                            a.type === 'budget_exceeded' ||
                            a.type === 'daily_budget_exceeded' ||
                            a.type === 'project_budget_exceeded';
                          const canAllowOnce =
                            Boolean(a.event_target) &&
                            (a.type === 'security_block' ||
                              a.type === 'secret_dlp' ||
                              a.type === 'workspace_jail');

                          return (
                            <tr key={a.id} className="hover:bg-elevated/40">
                              <td className="px-4 py-3 whitespace-nowrap">
                                <SeverityBadge severity={a.severity} />
                              </td>
                              <td className="px-4 py-3 font-mono text-zinc-300 whitespace-nowrap">
                                {a.type}
                              </td>
                              <td className="px-4 py-3 max-w-[220px]">
                                <button
                                  type="button"
                                  onClick={() => setSelectedSessionId(a.session_id)}
                                  className="text-left group"
                                  title={`Inspect session ${a.session_id}`}
                                >
                                  <div
                                    dir="auto"
                                    className="text-indigo-300 group-hover:underline truncate max-w-[200px] font-medium"
                                  >
                                    {sessTitle}
                                  </div>
                                  <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-zinc-500">
                                    {a.session_agent && (
                                      <span className="uppercase">{a.session_agent}</span>
                                    )}
                                    {projBadge && <span>· {projBadge}</span>}
                                  </div>
                                </button>
                              </td>
                              <td className="px-4 py-3 text-zinc-200 max-w-md">
                                <div>{a.message}</div>
                                {a.event_target && (
                                  <div
                                    className="mt-1 font-mono text-[11px] text-zinc-400 truncate max-w-md"
                                    title={a.event_target}
                                  >
                                    target: {a.event_target}
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3 font-mono text-zinc-500 whitespace-nowrap">
                                {a.rule_id ?? '-'}
                              </td>
                              <td className="px-4 py-3 text-zinc-500 whitespace-nowrap">
                                {timeAgo(a.created_at)}
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1">
                                  {isTurnAlert && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleExtendSession(a.session_id, { addCalls: 100 })
                                      }
                                      className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                    >
                                      +100c
                                    </button>
                                  )}
                                  {isBudgetAlert && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleExtendSession(a.session_id, {
                                          addBudgetUsd: 5,
                                        })
                                      }
                                      className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                    >
                                      +$5
                                    </button>
                                  )}
                                  {canAllowOnce && a.event_target && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleAllowOnceTarget({
                                          actionType: a.event_action_type || 'shell',
                                          target: a.event_target!,
                                          ruleId: a.rule_id,
                                          ttlSeconds: 300,
                                        })
                                      }
                                      className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                                    >
                                      Allow 5m
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setSelectedSessionId(a.session_id)}
                                    className="rounded border border-border bg-elevated px-2 py-0.5 text-[10px] text-zinc-300 hover:text-zinc-100"
                                  >
                                    Inspect
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <PaginationBar
                  total={alertsTotal}
                  limit={alertsLimit}
                  offset={alertsOffset}
                  loading={alertsLoading}
                  itemLabel="alerts"
                  pageSizeOptions={[20, 50, 100]}
                  onPageChange={setAlertsOffset}
                  onPageSizeChange={(nextLim) => {
                    setAlertsLimit(nextLim);
                    setAlertsOffset(0);
                  }}
                />
              </div>
            </div>
          )}

          {tab === 'rules' && (
            <RulesEditor
              onSaved={() => void loadOverviewData()}
              onToast={showToast}
              externalMtimeMs={overview?.configMtimeMs}
              externalConfigPath={overview?.configPath}
            />
          )}

          {tab === 'system' && (
            <div className="space-y-6">
              {/* Doctor Diagnostics */}
              <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Stethoscope className="h-4 w-4 text-indigo-400" />
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">
                        System Health Diagnostics (<code className="font-mono">hookguard doctor</code>)
                      </h2>
                      <p className="text-xs text-zinc-500">
                        Verifies Node runtime, CLI PATH, config schema, agent hook files, SQLite WAL,
                        and sub-50ms engine self-test
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={doctorLoading}
                    onClick={() => void loadDoctor()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border bg-elevated px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${doctorLoading ? 'animate-spin' : ''}`} />
                    {doctorLoading ? 'Running...' : 'Run Diagnostics'}
                  </button>
                </div>

                {doctor && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {doctor.checks.map((chk) => {
                      const badgeStyle =
                        chk.status === 'pass'
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : chk.status === 'warn'
                            ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                            : 'bg-rose-500/15 text-rose-300 border-rose-500/30';
                      return (
                        <div
                          key={chk.id}
                          className="rounded-lg border border-border bg-elevated/40 p-3.5 text-xs space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-zinc-100">{chk.label}</span>
                            <span
                              className={`rounded px-2 py-0.5 font-mono text-[10px] uppercase border ${badgeStyle}`}
                            >
                              {chk.status}
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-zinc-300 break-words">
                            {chk.detail}
                          </div>
                          {chk.hint && (
                            <div className="text-[11px] text-amber-300/90">Hint: {chk.hint}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Allow-Once Lease Manager */}
              <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <KeyRound className="h-4 w-4 text-emerald-400" />
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">
                        Single-Use Allow-Once Leases
                      </h2>
                      <p className="text-xs text-zinc-500">
                        Temporary one-shot leases consumed automatically on the next matching retry
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowGrantForm((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <PlusCircle className="h-3.5 w-3.5" />
                    {showGrantForm ? 'Hide Form' : 'Grant Allow-Once'}
                  </button>
                </div>

                {showGrantForm && (
                  <form
                    onSubmit={handleManualGrantSubmit}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-elevated/50 p-3"
                  >
                    <select
                      value={grantActionType}
                      onChange={(e) =>
                        setGrantActionType(
                          e.target.value as 'shell' | 'file_read' | 'file_write' | 'mcp',
                        )
                      }
                      aria-label="Lease action type"
                      className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-zinc-200"
                    >
                      <option value="shell">Shell Command</option>
                      <option value="file_read">File Read</option>
                      <option value="file_write">File Write</option>
                      <option value="mcp">MCP Tool</option>
                    </select>
                    <input
                      type="text"
                      value={grantTarget}
                      onChange={(e) => setGrantTarget(e.target.value)}
                      placeholder="Exact command, file path, or MCP server/tool..."
                      className="flex-1 min-w-[240px] rounded-md border border-border bg-surface px-3 py-1.5 font-mono text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
                    />
                    <select
                      value={grantTtlSeconds}
                      onChange={(e) => setGrantTtlSeconds(Number(e.target.value))}
                      aria-label="Lease TTL"
                      className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs text-zinc-200"
                    >
                      <option value={300}>5 minutes</option>
                      <option value={900}>15 minutes</option>
                      <option value={1800}>30 minutes</option>
                    </select>
                    <button
                      type="submit"
                      disabled={granting || !grantTarget.trim()}
                      className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {granting ? 'Granting...' : 'Create Lease'}
                    </button>
                  </form>
                )}

                {activeAllowOnceVisible.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-zinc-500">
                    No active allow-once leases right now.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-border bg-elevated/50 text-zinc-400">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">ID</th>
                          <th className="px-4 py-2.5 font-medium">Action</th>
                          <th className="px-4 py-2.5 font-medium">Target</th>
                          <th className="px-4 py-2.5 font-medium">Expires In</th>
                          <th className="px-4 py-2.5 font-medium text-right">Control</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {activeAllowOnceVisible.map((g) => (
                          <tr key={g.id} className="hover:bg-elevated/30">
                            <td className="px-4 py-2.5 font-mono text-zinc-400">#{g.id}</td>
                            <td className="px-4 py-2.5 font-mono uppercase text-zinc-300">
                              {g.action_type}
                            </td>
                            <td
                              className="px-4 py-2.5 font-mono text-zinc-200 max-w-md truncate"
                              title={g.target}
                            >
                              {g.target}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-emerald-300">
                              {formatCountdown(g.expires_at, nowMs)}
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => void handleRevokeAllowOnce(g.id)}
                                className="rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-0.5 text-[11px] text-rose-300 hover:bg-rose-500/20"
                              >
                                Revoke
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* SQLite Telemetry Retention & Prune */}
              <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Database className="h-4 w-4 text-amber-400" />
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-100">
                        SQLite Storage &amp; Retention Pruning
                      </h2>
                      <p className="text-xs text-zinc-500">
                        Database:{' '}
                        <span className="font-mono text-zinc-300">
                          {doctor?.dbPath ?? overview?.dbPath}
                        </span>{' '}
                        ({formatBytes(doctor?.dbSizeBytes)})
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {[7, 14, 30, 90].map((days) => (
                    <button
                      key={days}
                      type="button"
                      disabled={pruning}
                      onClick={() => setPendingPruneDays(days)}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                        pendingPruneDays === days
                          ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                          : 'border-border bg-elevated text-zinc-300 hover:text-zinc-100'
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                      Prune older than {days}d
                    </button>
                  ))}

                  {pendingPruneDays !== null && (
                    <div className="inline-flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1 text-xs text-rose-200">
                      <span>Delete telemetry older than {pendingPruneDays} days?</span>
                      <button
                        type="button"
                        disabled={pruning}
                        onClick={() => void handleConfirmPrune(pendingPruneDays)}
                        className="rounded bg-rose-600 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-50"
                      >
                        {pruning ? 'Pruning...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingPruneDays(null)}
                        className="text-[11px] text-zinc-400 hover:text-zinc-200"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}
        </div>
      </main>

      {/* Slide-Over Session Drawer */}
      <SessionDrawer
        sessionId={selectedSessionId}
        initialSession={selectedSessionSnapshot}
        maxCallsPerSession={maxCallsCap}
        contextAdvisor={overview?.contextAdvisor}
        refreshToken={refreshTick}
        onClose={() => setSelectedSessionId(null)}
        onExtendSession={handleExtendSession}
        onDeleteSession={handleDeleteSession}
        onAllowOnceFromEvent={handleAllowOnceFromEvent}
        onCreateRuleFromEvent={handleCreateRuleFromEvent}
      />

      {/* Interactive Quick Guide Drawer */}
      <GuideDrawer
        open={showGuide}
        onClose={() => setShowGuide(false)}
        onNavigateTab={(targetTab) => setTab(targetTab)}
      />

      {/* Global Floating Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-[60] flex max-w-md items-center gap-2.5 rounded-xl border px-4 py-3 text-xs shadow-2xl backdrop-blur ${
            toast.tone === 'success'
              ? 'border-emerald-500/40 bg-zinc-900/95 text-emerald-200'
              : toast.tone === 'error'
                ? 'border-rose-500/40 bg-zinc-900/95 text-rose-200'
                : 'border-indigo-500/40 bg-zinc-900/95 text-indigo-200'
          }`}
        >
          {toast.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          ) : toast.tone === 'error' ? (
            <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
          ) : (
            <ShieldCheck className="h-4 w-4 text-indigo-400 shrink-0" />
          )}
          <span className="leading-relaxed">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="ml-1 rounded p-0.5 text-zinc-400 hover:text-zinc-100"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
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

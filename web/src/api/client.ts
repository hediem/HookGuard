export interface OverviewStats {
  totalSessions: number;
  activeSessions: number;
  totalCalls: number;
  blockedCalls: number;
  warnedCalls: number;
  loopAlerts: number;
  totalCostUsd: number;
  avgLatencyMs: number;
}

export interface OverviewResponse {
  overview: OverviewStats;
  mode: 'enforce' | 'audit';
  configPath: string | null;
  configMtimeMs?: number;
  dbPath: string;
  budgetLimitUsd: number;
  dailySpentUsd?: number;
  dailyLimitUsd?: number | null;
  projectLimitUsd?: number | null;
  maxCallsPerSession?: number | null;
  activeAllowOnceCount?: number;
  contextAdvisor?: {
    enabled: boolean;
    warnTokens: number;
    criticalTokens: number;
    cooldownTokens: number;
  };
}

export interface SessionRecord {
  id: string;
  title?: string | null;
  agent: string;
  workspace_path: string;
  project_id: string | null;
  model_name: string | null;
  status: string;
  total_calls: number;
  blocked_calls: number;
  warned_calls: number;
  loop_alerts: number;
  estimated_input_tokens: number;
  estimated_cached_tokens: number;
  estimated_output_tokens: number;
  estimated_cost_usd: number;
  budget_limit_usd: number;
  extra_calls?: number;
  extra_budget_usd?: number;
  active_context_tokens?: number;
  compact_count?: number;
  last_compact_warn_tokens?: number;
  is_subagent?: number;
  parent_session_id?: string | null;
  usage_source?: string;
  started_at: number;
  updated_at: number;
}

export interface ProjectRollup {
  projectId: string;
  laneCount: number;
  activeLanes: number;
  totalCalls: number;
  blockedCalls: number;
  loopAlerts: number;
  estimatedInputTokens: number;
  estimatedCachedTokens: number;
  estimatedOutputTokens: number;
  totalCostUsd: number;
  lastUpdatedAt: number;
}

export interface ToolEventRecord {
  id: number;
  session_id: string;
  tool_call_id: string | null;
  phase: string;
  tool_name: string;
  action_type: string;
  target: string;
  decision: 'allow' | 'warn' | 'block';
  matched_rule_id: string | null;
  reason: string | null;
  is_error: number;
  error_summary: string | null;
  estimated_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
  created_at: number;
}

export interface AlertRecord {
  id: number;
  session_id: string;
  tool_event_id: number | null;
  type: string;
  severity: 'info' | 'warn' | 'critical';
  rule_id: string | null;
  title: string;
  message: string;
  metadata_json: string | null;
  created_at: number;
  session_title?: string | null;
  session_agent?: string | null;
  workspace_path?: string | null;
  project_id?: string | null;
  session_status?: string | null;
  event_target?: string | null;
  event_action_type?: string | null;
  event_tool_name?: string | null;
}

export interface AllowOnceGrantRecord {
  id: number;
  action_type: string;
  target: string;
  normalized_hash: string;
  rule_id: string | null;
  expires_at: number;
  consumed_at: number | null;
  created_at: number;
}

export interface PaginatedSessionsResponse {
  sessions: SessionRecord[];
  total: number;
  limit: number;
  offset: number;
  distinctProjects?: string[];
  distinctAgents?: string[];
}

export interface PaginatedAlertsResponse {
  alerts: AlertRecord[];
  total: number;
  limit: number;
  offset: number;
  typeCounts?: Record<string, number>;
}

export interface PaginatedEventsResponse {
  events: ToolEventRecord[];
  total: number;
  limit: number;
  offset: number;
}

export interface PaginatedProjectsResponse {
  projects: ProjectRollup[];
  total: number;
  limit: number;
  offset: number;
}

export interface ConfigResponse {
  configPath: string;
  exists: boolean;
  mtimeMs?: number;
  parseError?: string;
  rawYaml: string;
  parsed: {
    mode: 'enforce' | 'audit';
    presets: string[];
    rules: Array<{
      id: string;
      description?: string;
      target: string;
      action: string;
      message: string;
      enabled?: boolean;
      locked?: boolean;
    }>;
    loop_detection: {
      enabled: boolean;
      max_repeated_failures: number;
      max_same_command: number;
      file_thrash_threshold: number;
      action: string;
    };
    budget: {
      enabled: boolean;
      session_limit_usd: number;
      daily_limit_usd?: number;
      project_limit_usd?: number;
      max_calls_per_session?: number;
      warn_at_percent: number;
      block_at_percent: number;
      on_exceed: string;
    };
    secret_dlp?: { enabled: boolean; action: string };
    token_misuse?: { enabled: boolean; max_step_tokens: number };
    workspace_jail?: { enabled: boolean; action: string };
    output_scanner?: { enabled: boolean; severity: string };
    context_advisor?: {
      enabled: boolean;
      warn_tokens: number;
      critical_tokens: number;
      cooldown_tokens: number;
    };
    concurrency_guard?: { enabled: boolean; max_concurrent: number };
    bloat_detection?: { enabled: boolean; action: string };
  };
}

export interface SingleRuleTestResult {
  mode: 'enforce' | 'audit';
  configPath: string | null;
  actionType: string;
  target: string;
  canonicalPath?: string;
  candidatePaths?: string[];
  decision: 'allow' | 'warn' | 'block';
  matchedRuleId: string | null;
  reason: string | null;
}

export interface ReplayChange {
  eventId: number;
  sessionId: string;
  actionType: string;
  target: string;
  oldDecision: string;
  newDecision: 'allow' | 'warn' | 'block';
  oldRuleId: string | null;
  newRuleId: string | null;
  reason?: string;
}

export interface ReplayTestResult {
  mode: 'enforce' | 'audit';
  configPath: string | null;
  totalReplayed: number;
  unchanged: number;
  changedCount: number;
  newlyBlocked: number;
  newlyWarned: number;
  newlyAllowed: number;
  changes: ReplayChange[];
  totalChanges: number;
  limit: number;
  offset: number;
}

export interface DiagnosticCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  hint?: string;
}

export interface DoctorReport {
  ok: boolean;
  cwd: string;
  dbPath: string;
  dbSizeBytes: number;
  checks: DiagnosticCheck[];
}

export interface PruneResponse {
  ok: boolean;
  days: number;
  deletedSessions: number;
  deletedEvents: number;
  deletedAlerts: number;
  deletedGrants: number;
  dbSizeBytes: number;
}

export {
  getProjectBadgeName,
  getSessionDisplayTitle,
  getSessionTooltip,
  getShortSessionId,
} from '../utils/sessionFormat';

export function isSubagentSession(session?: SessionRecord | null): boolean {
  if (!session) return false;
  if (session.is_subagent) return true;
  if (session.parent_session_id && session.parent_session_id.trim()) return true;
  if (typeof session.title === 'string' && session.title.trim().startsWith('↳')) return true;
  return false;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const isMutating = method === 'POST' || method === 'PUT' || method === 'DELETE';
  const mergedHeaders = new Headers(init?.headers);

  if (isMutating) {
    mergedHeaders.set('X-HookGuard-Request', '1');
    if (!mergedHeaders.has('Content-Type')) {
      mergedHeaders.set('Content-Type', 'application/json');
    }
  }

  const res = await fetch(url, {
    ...init,
    headers: mergedHeaders,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getOverview: () => fetchJson<OverviewResponse>('/api/overview'),

  getSessions: (
    params:
      | number
      | {
          limit?: number;
          offset?: number;
          search?: string;
          project?: string;
          agent?: string;
          status?: string;
        } = 25,
  ) => {
    const qs = new URLSearchParams();
    if (typeof params === 'number') {
      qs.set('limit', String(params));
    } else {
      if (params.limit !== undefined) qs.set('limit', String(params.limit));
      if (params.offset !== undefined) qs.set('offset', String(params.offset));
      if (params.search) qs.set('search', params.search);
      if (params.project && params.project !== 'all') qs.set('project', params.project);
      if (params.agent && params.agent !== 'all') qs.set('agent', params.agent);
      if (params.status && params.status !== 'all') qs.set('status', params.status);
    }
    return fetchJson<PaginatedSessionsResponse>(`/api/sessions?${qs.toString()}`);
  },

  getSession: (sessionId: string) =>
    fetchJson<{ session: SessionRecord }>(`/api/sessions/${encodeURIComponent(sessionId)}`),

  deleteSession: (sessionId: string) =>
    fetchJson<{ ok: boolean; deletedId: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' },
    ),

  getProjects: (params: number | { limit?: number; offset?: number } = 20) => {
    const qs = new URLSearchParams();
    if (typeof params === 'number') {
      qs.set('limit', String(params));
    } else {
      if (params.limit !== undefined) qs.set('limit', String(params.limit));
      if (params.offset !== undefined) qs.set('offset', String(params.offset));
    }
    return fetchJson<PaginatedProjectsResponse>(`/api/projects?${qs.toString()}`);
  },

  getEvents: (params?: {
    sessionId?: string;
    decision?: string;
    phase?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.sessionId) qs.set('sessionId', params.sessionId);
    if (params?.decision && params.decision !== 'all') qs.set('decision', params.decision);
    if (params?.phase && params.phase !== 'all') qs.set('phase', params.phase);
    if (params?.search) qs.set('search', params.search);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    return fetchJson<PaginatedEventsResponse>(`/api/events?${qs.toString()}`);
  },

  getAlerts: (params?: {
    sessionId?: string;
    type?: string;
    severity?: string;
    search?: string;
    project?: string;
    agent?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.sessionId) qs.set('sessionId', params.sessionId);
    if (params?.type && params.type !== 'all') qs.set('type', params.type);
    if (params?.severity && params.severity !== 'all') qs.set('severity', params.severity);
    if (params?.search) qs.set('search', params.search);
    if (params?.project && params.project !== 'all') qs.set('project', params.project);
    if (params?.agent && params.agent !== 'all') qs.set('agent', params.agent);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    return fetchJson<PaginatedAlertsResponse>(`/api/alerts?${qs.toString()}`);
  },

  getConfig: () => fetchJson<ConfigResponse>('/api/config'),

  saveConfig: (rawYaml: string) =>
    fetchJson<{
      ok: boolean;
      configPath: string;
      mtimeMs?: number;
      parsed: ConfigResponse['parsed'];
    }>('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawYaml }),
    }),

  patchConfig: (payload: {
    mode?: 'enforce' | 'audit';
    togglePreset?: string;
    presets?: string[];
    features?: Record<string, boolean>;
  }) =>
    fetchJson<{
      ok: boolean;
      configPath: string;
      mtimeMs?: number;
      rawYaml: string;
      parsed: ConfigResponse['parsed'];
    }>('/api/config/patch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  createRuleFromEvent: (payload: { actionType: string; target: string; message?: string }) =>
    fetchJson<{ ok: boolean; rule: { id: string }; configPath: string }>('/api/rules/from-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  testRule: (payload: {
    actionType: string;
    target: string;
    argsJson?: string;
    draftYaml?: string;
  }) =>
    fetchJson<SingleRuleTestResult>('/api/rules/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  replayRules: (payload: {
    sessionId?: string;
    maxEvents?: number;
    limit?: number;
    offset?: number;
    draftYaml?: string;
  }) =>
    fetchJson<ReplayTestResult>('/api/rules/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, replay: true }),
    }),

  listAllowOnce: () => fetchJson<{ grants: AllowOnceGrantRecord[] }>('/api/allow-once'),

  createAllowOnce: (payload: {
    actionType: string;
    target: string;
    ruleId?: string | null;
    ttlSeconds?: number;
  }) =>
    fetchJson<{ ok: boolean; grant: AllowOnceGrantRecord }>('/api/allow-once', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  revokeAllowOnce: (grantId: number) =>
    fetchJson<{ ok: boolean; revokedId: number }>(`/api/allow-once/${grantId}`, {
      method: 'DELETE',
    }),

  getSessionExportUrl: (sessionId: string, format: 'md' | 'json') =>
    `/api/sessions/${encodeURIComponent(sessionId)}/export?format=${format}`,

  extendSession: (sessionId: string, payload: { addCalls?: number; addBudgetUsd?: number }) =>
    fetchJson<{ ok: boolean; session: SessionRecord }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/extend`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),

  getDoctor: () => fetchJson<DoctorReport>('/api/doctor'),

  pruneRecords: (days: number) =>
    fetchJson<PruneResponse>('/api/prune', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days }),
    }),
};

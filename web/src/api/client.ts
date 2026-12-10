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
}

export interface ConfigResponse {
  configPath: string;
  exists: boolean;
  mtimeMs?: number;
  parseError?: string;
  rawYaml: string;
  parsed: {
    mode: string;
    presets: string[];
    rules: Array<{
      id: string;
      description?: string;
      target: string;
      action: string;
      message: string;
      enabled?: boolean;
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
      warn_at_percent: number;
      block_at_percent: number;
      on_exceed: string;
    };
  };
}

export {
  getProjectBadgeName,
  getSessionDisplayTitle,
  getSessionTooltip,
  getShortSessionId,
} from '../utils/sessionFormat';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getOverview: () => fetchJson<OverviewResponse>('/api/overview'),
  getSessions: (limit = 50) =>
    fetchJson<{ sessions: SessionRecord[] }>(`/api/sessions?limit=${limit}`),
  getProjects: (limit = 20) =>
    fetchJson<{ projects: ProjectRollup[] }>(`/api/projects?limit=${limit}`),
  getEvents: (params?: { sessionId?: string; decision?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.sessionId) qs.set('sessionId', params.sessionId);
    if (params?.decision) qs.set('decision', params.decision);
    if (params?.limit) qs.set('limit', String(params.limit));
    return fetchJson<{ events: ToolEventRecord[] }>(`/api/events?${qs.toString()}`);
  },
  getAlerts: (params?: { sessionId?: string; type?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.sessionId) qs.set('sessionId', params.sessionId);
    if (params?.type) qs.set('type', params.type);
    if (params?.limit) qs.set('limit', String(params.limit));
    return fetchJson<{ alerts: AlertRecord[] }>(`/api/alerts?${qs.toString()}`);
  },
  getConfig: () => fetchJson<ConfigResponse>('/api/config'),
  saveConfig: (rawYaml: string) =>
    fetchJson<{ ok: boolean; configPath: string; mtimeMs?: number; parsed: ConfigResponse['parsed'] }>('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawYaml }),
    }),
  createRuleFromEvent: (payload: { actionType: string; target: string; message?: string }) =>
    fetchJson<{ ok: boolean; rule: { id: string }; configPath: string }>('/api/rules/from-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  createAllowOnce: (payload: {
    actionType: string;
    target: string;
    ruleId?: string | null;
    ttlSeconds?: number;
  }) =>
    fetchJson<{ ok: boolean; grant: { id: number; target: string; expires_at: number } }>(
      '/api/allow-once',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),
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
};

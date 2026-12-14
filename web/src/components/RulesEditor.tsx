import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  History,
  Play,
  RefreshCw,
  Save,
  Shield,
  Sliders,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  api,
  type ConfigResponse,
  type ReplayTestResult,
  type SingleRuleTestResult,
} from '../api/client';
import { PaginationBar } from './PaginationBar';

interface RulesEditorProps {
  onSaved: () => void;
  onToast?: (message: string, tone?: 'info' | 'success' | 'error') => void;
  externalMtimeMs?: number;
  externalConfigPath?: string | null;
}

const ALL_PRESETS = [
  { id: 'recommended', label: 'recommended' },
  { id: 'database-safe', label: 'database-safe' },
  { id: 'cloud-safe', label: 'cloud-safe' },
  { id: 'mcp-safe', label: 'mcp-safe' },
  { id: 'autonomous', label: 'autonomous' },
] as const;

const GUARD_TOGGLES = [
  { key: 'secret_dlp', label: 'Secret DLP' },
  { key: 'loop_detection', label: 'Loop Detection' },
  { key: 'token_misuse', label: 'Token Misuse' },
  { key: 'context_advisor', label: 'Context /compact Advisor' },
  { key: 'workspace_jail', label: 'Workspace Jail' },
  { key: 'output_scanner', label: 'Output Scanner' },
  { key: 'concurrency_guard', label: 'Concurrency Guard' },
] as const;

export const RulesEditor: React.FC<RulesEditorProps> = ({
  onSaved,
  onToast,
  externalMtimeMs,
  externalConfigPath,
}) => {
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [yamlText, setYamlText] = useState('');
  const [diskYaml, setDiskYaml] = useState('');
  const [loadedMtimeMs, setLoadedMtimeMs] = useState<number>(0);
  const [reloading, setReloading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [patching, setPatching] = useState(false);
  const [externalChangePending, setExternalChangePending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  // Rule Sandbox & History Replay state
  const [sandboxTab, setSandboxTab] = useState<'dry-run' | 'replay'>('dry-run');
  const [testActionType, setTestActionType] = useState<'shell' | 'file_read' | 'file_write' | 'mcp'>('shell');
  const [testTarget, setTestTarget] = useState('');
  const [testArgsJson, setTestArgsJson] = useState('');
  const [testingRule, setTestingRule] = useState(false);
  const [testResult, setTestResult] = useState<SingleRuleTestResult | null>(null);

  const [replaySessionId, setReplaySessionId] = useState('');
  const [replayLimit, setReplayLimit] = useState(15);
  const [replayOffset, setReplayOffset] = useState(0);
  const [replaying, setReplaying] = useState(false);
  const [replayResult, setReplayResult] = useState<ReplayTestResult | null>(null);

  const isDirty = config !== null && yamlText !== diskYaml;

  const loadFromDisk = useCallback(async (reason?: 'init' | 'manual' | 'auto') => {
    if (reason === 'manual' || reason === 'auto') {
      setReloading(true);
    }
    try {
      const res = await api.getConfig();
      setConfig(res);
      setYamlText(res.rawYaml);
      setDiskYaml(res.rawYaml);
      setLoadedMtimeMs(res.mtimeMs ?? 0);
      setExternalChangePending(false);
      setError(res.parseError ?? null);
      if (reason === 'manual') {
        setSavedMessage(`Reloaded from disk (${res.configPath})`);
      } else if (reason === 'auto') {
        setSavedMessage(`Auto-synced external changes (${res.configPath})`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load config');
    } finally {
      setReloading(false);
    }
  }, []);

  useEffect(() => {
    void loadFromDisk('init');
  }, [loadFromDisk]);

  useEffect(() => {
    if (!config || saving || reloading || patching) return;
    if (externalMtimeMs === undefined) return;

    const mtimeChanged = externalMtimeMs !== loadedMtimeMs;
    const pathAppeared = Boolean(externalConfigPath) && !config.exists;

    if (!mtimeChanged && !pathAppeared) return;

    if (!isDirty) {
      void loadFromDisk('auto');
    } else {
      setExternalChangePending(true);
    }
  }, [
    config,
    externalConfigPath,
    externalMtimeMs,
    isDirty,
    loadFromDisk,
    loadedMtimeMs,
    patching,
    reloading,
    saving,
  ]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSavedMessage(null);
    try {
      const res = await api.saveConfig(yamlText);
      const nextMtime = res.mtimeMs ?? loadedMtimeMs;
      setDiskYaml(yamlText);
      setLoadedMtimeMs(nextMtime);
      setExternalChangePending(false);
      setConfig((prev) =>
        prev
          ? {
              ...prev,
              exists: true,
              configPath: res.configPath,
              mtimeMs: nextMtime,
              rawYaml: yamlText,
              parsed: res.parsed,
            }
          : prev,
      );
      const msg = `Saved & validated (${res.configPath})`;
      setSavedMessage(msg);
      onToast?.(msg, 'success');
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Validation failed';
      setError(msg);
      onToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleQuickPatch = async (
    payload: Parameters<typeof api.patchConfig>[0],
    summaryLabel: string,
  ) => {
    if (isDirty) return;
    setPatching(true);
    setError(null);
    try {
      const res = await api.patchConfig(payload);
      const nextMtime = res.mtimeMs ?? loadedMtimeMs;
      setYamlText(res.rawYaml);
      setDiskYaml(res.rawYaml);
      setLoadedMtimeMs(nextMtime);
      setExternalChangePending(false);
      setConfig((prev) =>
        prev
          ? {
              ...prev,
              exists: true,
              configPath: res.configPath,
              mtimeMs: nextMtime,
              rawYaml: res.rawYaml,
              parsed: res.parsed,
            }
          : prev,
      );
      setSavedMessage(`${summaryLabel} (${res.configPath})`);
      onToast?.(summaryLabel, 'success');
      onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update configuration';
      setError(msg);
      onToast?.(msg, 'error');
    } finally {
      setPatching(false);
    }
  };

  const handleRunDryTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testTarget.trim()) return;
    setTestingRule(true);
    setError(null);
    try {
      const res = await api.testRule({
        actionType: testActionType,
        target: testTarget.trim(),
        argsJson: testArgsJson.trim() || undefined,
        draftYaml: yamlText,
      });
      setTestResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dry-run test failed');
    } finally {
      setTestingRule(false);
    }
  };

  const runReplay = useCallback(
    async (nextOffset: number, nextLimit: number) => {
      setReplaying(true);
      setError(null);
      try {
        const res = await api.replayRules({
          sessionId: replaySessionId.trim() || undefined,
          maxEvents: 400,
          limit: nextLimit,
          offset: nextOffset,
          draftYaml: yamlText,
        });
        setReplayResult(res);
        setReplayOffset(nextOffset);
        setReplayLimit(nextLimit);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'History replay failed');
      } finally {
        setReplaying(false);
      }
    },
    [replaySessionId, yamlText],
  );

  const isGuardEnabled = (key: (typeof GUARD_TOGGLES)[number]['key']): boolean => {
    const p = config?.parsed;
    if (!p) return false;
    if (key === 'loop_detection') return Boolean(p.loop_detection?.enabled);
    return Boolean(p[key]?.enabled);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-zinc-100">Guardrail Configuration</h2>
            {isDirty && (
              <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[10px] font-mono uppercase text-amber-300 border border-amber-500/30">
                Unsaved edits
              </span>
            )}
          </div>
          <p className="text-xs font-mono text-zinc-500 mt-0.5">
            {config?.configPath ?? 'Loading...'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadFromDisk('manual')}
            disabled={reloading || saving}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-elevated disabled:opacity-50 transition-colors"
            title="Reload hookguard.yaml from disk"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reloading ? 'animate-spin' : ''}`} />
            {reloading ? 'Reloading...' : 'Reload'}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-md bg-indigo-500 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-400 disabled:opacity-50 transition-colors"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Validating & Saving...' : 'Save hookguard.yaml'}
          </button>
        </div>
      </div>

      {externalChangePending && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
            <span>
              <code className="font-mono">hookguard.yaml</code> changed on disk while you have
              unsaved edits in the editor.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadFromDisk('manual')}
            className="rounded border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30 transition-colors"
          >
            Reload from disk
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200">
          <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
          <pre className="whitespace-pre-wrap font-mono">{error}</pre>
        </div>
      )}

      {savedMessage && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
          <span>{savedMessage}</span>
        </div>
      )}

      {/* Visual Quick Toggles */}
      {config?.parsed && (
        <section className="rounded-xl border border-border bg-surface p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
              <Sliders className="h-3.5 w-3.5 text-indigo-400" />
              <span>1-Click Policy &amp; Guard Toggles</span>
            </div>
            {isDirty && (
              <span className="text-[11px] text-amber-300">
                Save or reload manual YAML edits first to enable 1-click toggles
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-6">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                Enforcement Mode
              </div>
              <div className="inline-flex rounded-lg border border-border bg-elevated/50 p-0.5">
                {(['enforce', 'audit'] as const).map((m) => {
                  const active = config.parsed.mode === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      disabled={isDirty || patching}
                      onClick={() =>
                        void handleQuickPatch({ mode: m }, `Switched mode to ${m.toUpperCase()}`)
                      }
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-mono text-xs uppercase transition-colors disabled:opacity-40 ${
                        active
                          ? m === 'enforce'
                            ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                            : 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <Shield className="h-3 w-3" />
                      {m}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex-1 min-w-[260px]">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                Rule Presets
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {ALL_PRESETS.map((preset) => {
                  const enabled = config.parsed.presets.includes(preset.id);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={isDirty || patching}
                      onClick={() =>
                        void handleQuickPatch(
                          { togglePreset: preset.id },
                          `${enabled ? 'Disabled' : 'Enabled'} preset "${preset.id}"`,
                        )
                      }
                      className={`rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors disabled:opacity-40 ${
                        enabled
                          ? 'border-indigo-500/40 bg-indigo-500/20 text-indigo-200'
                          : 'border-border bg-elevated/40 text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {enabled ? '✓ ' : '+ '}
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div>
            <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
              Active Guards
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {GUARD_TOGGLES.map((guard) => {
                const enabled = isGuardEnabled(guard.key);
                return (
                  <button
                    key={guard.key}
                    type="button"
                    disabled={isDirty || patching}
                    onClick={() =>
                      void handleQuickPatch(
                        { features: { [guard.key]: !enabled } },
                        `${enabled ? 'Disabled' : 'Enabled'} ${guard.label}`,
                      )
                    }
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors disabled:opacity-40 ${
                      enabled
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                        : 'border-border bg-elevated/30 text-zinc-500 hover:text-zinc-300'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        enabled ? 'bg-emerald-400' : 'bg-zinc-600'
                      }`}
                    />
                    {guard.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* Interactive Rule Sandbox & History Replay */}
      <section className="rounded-xl border border-border bg-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-elevated/50 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSandboxTab('dry-run')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                sandboxTab === 'dry-run'
                  ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/40'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Rule Sandbox (Dry-Run)
            </button>
            <button
              type="button"
              onClick={() => setSandboxTab('replay')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                sandboxTab === 'replay'
                  ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/40'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              History Replay Diff
            </button>
          </div>
          <span className="text-[11px] font-mono text-zinc-500">
            Evaluates against current YAML editor draft
          </span>
        </div>

        {sandboxTab === 'dry-run' ? (
          <div className="p-4 space-y-3">
            <form onSubmit={handleRunDryTest} className="flex flex-wrap items-center gap-2">
              <select
                value={testActionType}
                onChange={(e) =>
                  setTestActionType(
                    e.target.value as 'shell' | 'file_read' | 'file_write' | 'mcp',
                  )
                }
                aria-label="Test action type"
                className="rounded-lg border border-border bg-elevated px-3 py-1.5 text-xs text-zinc-200 focus:border-indigo-500/50 focus:outline-none"
              >
                <option value="shell">Shell Command</option>
                <option value="file_read">File Read</option>
                <option value="file_write">File Write</option>
                <option value="mcp">MCP Tool</option>
              </select>

              <input
                type="text"
                value={testTarget}
                onChange={(e) => setTestTarget(e.target.value)}
                placeholder={
                  testActionType === 'shell'
                    ? 'e.g. rm -rf ./dist or git push --force'
                    : testActionType === 'mcp'
                      ? 'e.g. postgres/query'
                      : 'e.g. .env.production or ~/.ssh/id_rsa'
                }
                className="flex-1 min-w-[220px] rounded-lg border border-border bg-elevated px-3 py-1.5 font-mono text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
              />

              {(testActionType === 'mcp' || testActionType === 'file_write') && (
                <input
                  type="text"
                  value={testArgsJson}
                  onChange={(e) => setTestArgsJson(e.target.value)}
                  placeholder={
                    testActionType === 'mcp'
                      ? 'Optional JSON args, e.g. {"sql":"DELETE FROM users"}'
                      : 'Optional file content preview (for Secret DLP test)'
                  }
                  className="flex-1 min-w-[220px] rounded-lg border border-border bg-elevated px-3 py-1.5 font-mono text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
                />
              )}

              <button
                type="submit"
                disabled={testingRule || !testTarget.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                {testingRule ? 'Testing...' : 'Evaluate'}
              </button>
            </form>

            {testResult && (
              <div className="rounded-lg border border-border bg-elevated/40 p-3 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded px-2 py-0.5 font-mono text-[11px] uppercase border ${
                      testResult.decision === 'block'
                        ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                        : testResult.decision === 'warn'
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                          : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    }`}
                  >
                    {testResult.decision}
                  </span>
                  <span className="font-mono text-zinc-300">
                    Rule: <strong className="text-zinc-100">{testResult.matchedRuleId ?? '(none)'}</strong>
                  </span>
                  <span className="font-mono text-zinc-500">mode={testResult.mode}</span>
                </div>
                {testResult.canonicalPath && (
                  <div className="font-mono text-[11px] text-zinc-400">
                    Canonical path: <span className="text-zinc-200">{testResult.canonicalPath}</span>
                  </div>
                )}
                {testResult.reason && (
                  <div className="text-zinc-300">{testResult.reason}</div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="p-4 pb-0 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={replaySessionId}
                onChange={(e) => setReplaySessionId(e.target.value)}
                placeholder="Optional session ID filter (leave blank for latest 400 calls)"
                className="flex-1 min-w-[240px] rounded-lg border border-border bg-elevated px-3 py-1.5 font-mono text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
              />
              <button
                type="button"
                disabled={replaying}
                onClick={() => void runReplay(0, replayLimit)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
              >
                <History className="h-3.5 w-3.5" />
                {replaying ? 'Replaying...' : 'Replay History vs Draft'}
              </button>
            </div>

            {replayResult && (
              <div>
                <div className="px-4 pb-3 flex flex-wrap items-center gap-2 text-xs font-mono">
                  <span className="rounded bg-elevated px-2 py-0.5 text-zinc-300 border border-border">
                    Replayed: {replayResult.totalReplayed}
                  </span>
                  <span className="rounded bg-elevated px-2 py-0.5 text-zinc-400 border border-border">
                    Unchanged: {replayResult.unchanged}
                  </span>
                  <span className="rounded bg-rose-500/15 px-2 py-0.5 text-rose-300 border border-rose-500/30">
                    +{replayResult.newlyBlocked} blocked
                  </span>
                  <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-300 border border-amber-500/30">
                    +{replayResult.newlyWarned} warned
                  </span>
                  <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300 border border-emerald-500/30">
                    +{replayResult.newlyAllowed} allowed
                  </span>
                </div>

                {replayResult.changes.length === 0 ? (
                  <div className="mx-4 mb-4 rounded-lg border border-dashed border-border p-4 text-center text-xs text-zinc-500">
                    No decision changes detected compared to recorded SQLite history.
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto border-t border-border">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-border bg-elevated/40 text-zinc-400">
                          <tr>
                            <th className="px-4 py-2 font-medium">Action</th>
                            <th className="px-4 py-2 font-medium">Target</th>
                            <th className="px-4 py-2 font-medium">Old → New</th>
                            <th className="px-4 py-2 font-medium">Matched Rule</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/60">
                          {replayResult.changes.map((c) => (
                            <tr key={c.eventId} className="hover:bg-elevated/30">
                              <td className="px-4 py-2 font-mono text-zinc-400">{c.actionType}</td>
                              <td
                                className="px-4 py-2 font-mono text-zinc-200 max-w-sm truncate"
                                title={c.target}
                              >
                                {c.target}
                              </td>
                              <td className="px-4 py-2 font-mono">
                                <span className="text-zinc-400 uppercase">{c.oldDecision}</span>
                                <span className="mx-1.5 text-zinc-600">→</span>
                                <span
                                  className={`uppercase font-semibold ${
                                    c.newDecision === 'block'
                                      ? 'text-rose-300'
                                      : c.newDecision === 'warn'
                                        ? 'text-amber-300'
                                        : 'text-emerald-300'
                                  }`}
                                >
                                  {c.newDecision}
                                </span>
                              </td>
                              <td className="px-4 py-2 font-mono text-zinc-400">
                                {c.newRuleId ?? '-'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <PaginationBar
                      total={replayResult.totalChanges}
                      limit={replayLimit}
                      offset={replayOffset}
                      loading={replaying}
                      compact
                      itemLabel="changes"
                      pageSizeOptions={[15, 30, 50]}
                      onPageChange={(nextOff) => void runReplay(nextOff, replayLimit)}
                      onPageSizeChange={(nextLim) => void runReplay(0, nextLim)}
                    />
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      <div className="rounded-xl border border-border bg-surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-border bg-elevated/60 px-4 py-2 text-xs text-zinc-400">
          <span className="font-mono">hookguard.yaml</span>
          <span>Validated with Zod before writing</span>
        </div>
        <textarea
          value={yamlText}
          onChange={(e) => setYamlText(e.target.value)}
          spellCheck={false}
          className="h-[460px] w-full resize-y bg-[#0c0c0f] p-4 font-mono text-xs leading-relaxed text-zinc-200 focus:outline-none"
        />
      </div>
    </div>
  );
};

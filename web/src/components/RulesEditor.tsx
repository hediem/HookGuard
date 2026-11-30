import { AlertCircle, CheckCircle2, Save, Shield } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { api, type ConfigResponse } from '../api/client';

interface RulesEditorProps {
  onSaved: () => void;
}

export const RulesEditor: React.FC<RulesEditorProps> = ({ onSaved }) => {
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [yamlText, setYamlText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  useEffect(() => {
    api
      .getConfig()
      .then((res) => {
        setConfig(res);
        setYamlText(res.rawYaml);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load config'));
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSavedMessage(null);
    try {
      const res = await api.saveConfig(yamlText);
      setConfig((prev) => (prev ? { ...prev, configPath: res.configPath, parsed: res.parsed } : prev));
      setSavedMessage(`Saved & validated (${res.configPath})`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validation failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">Guardrail Configuration</h2>
          <p className="text-xs font-mono text-zinc-500 mt-0.5">
            {config?.configPath ?? 'Loading...'}
          </p>
        </div>
        <button
          onClick={handleSave}
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-md bg-indigo-500 px-3.5 py-2 text-xs font-medium text-white shadow-sm hover:bg-indigo-400 disabled:opacity-50 transition-colors"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Validating & Saving...' : 'Save hookguard.yaml'}
        </button>
      </div>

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

      {config?.parsed && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-lg border border-border bg-surface p-4">
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">Enforcement Mode</div>
            <div className="mt-1.5 flex items-center gap-2">
              <Shield className="h-4 w-4 text-indigo-400" />
              <span className="font-mono text-sm font-semibold uppercase text-zinc-100">
                {config.parsed.mode}
              </span>
            </div>
          </div>
          <div className="rounded-lg border border-border bg-surface p-4">
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">Loop Threshold</div>
            <div className="mt-1.5 font-mono text-sm text-zinc-100">
              {config.parsed.loop_detection.max_repeated_failures} failed repeats /{' '}
              {config.parsed.loop_detection.file_thrash_threshold} file edits
            </div>
          </div>
          <div className="rounded-lg border border-border bg-surface p-4">
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">Session Budget</div>
            <div className="mt-1.5 font-mono text-sm text-zinc-100">
              ${config.parsed.budget.session_limit_usd.toFixed(2)} (warn{' '}
              {config.parsed.budget.warn_at_percent}% / {config.parsed.budget.on_exceed}{' '}
              {config.parsed.budget.block_at_percent}%)
            </div>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-border bg-surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-border bg-elevated/60 px-4 py-2 text-xs text-zinc-400">
          <span className="font-mono">hookguard.yaml</span>
          <span>Validated with Zod before writing</span>
        </div>
        <textarea
          value={yamlText}
          onChange={(e) => setYamlText(e.target.value)}
          spellCheck={false}
          className="h-[480px] w-full resize-y bg-[#0c0c0f] p-4 font-mono text-xs leading-relaxed text-zinc-200 focus:outline-none"
        />
      </div>
    </div>
  );
};

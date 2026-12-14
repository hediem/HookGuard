import {
  ArrowRight,
  BookOpen,
  FlaskConical,
  HelpCircle,
  KeyRound,
  PlusCircle,
  Repeat,
  Search,
  Shield,
  Stethoscope,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';

export type GuideTabTarget = 'overview' | 'sessions' | 'alerts' | 'rules' | 'system';

interface GuideDrawerProps {
  open: boolean;
  onClose: () => void;
  onNavigateTab: (tab: GuideTabTarget) => void;
}

type GuideCategory = 'all' | 'modes' | 'recovery' | 'rules' | 'context' | 'cli';

interface GuideTopic {
  id: string;
  category: Exclude<GuideCategory, 'all'>;
  title: string;
  badge: string;
  badgeStyle: string;
  icon: React.ReactNode;
  summary: string;
  bullets: string[];
  cliSnippet?: string;
  targetTab?: { tab: GuideTabTarget; label: string };
}

const GUIDE_TOPICS: GuideTopic[] = [
  {
    id: 'enforce-vs-audit',
    category: 'modes',
    title: 'ENFORCE vs. AUDIT (Shadow Mode)',
    badge: 'ENFORCE ↔ AUDIT',
    badgeStyle: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    icon: <Shield className="h-4 w-4 text-emerald-400" />,
    summary:
      'Switch how HookGuard handles rule matches, loops, and budget caps with 1 click in the sidebar footer or Rules tab.',
    bullets: [
      'ENFORCE mode actively blocks "block" decisions (deny) and prompts human confirmation on "warn" rules (ask / force_ask).',
      'AUDIT mode logs every finding, alert, and cost metric to SQLite without interrupting agent tool execution — ideal when testing new team rules.',
      'Changes write directly to hookguard.yaml and apply immediately on the very next agent tool call (<50ms).',
    ],
    targetTab: { tab: 'rules', label: 'Open Mode & Guard Toggles' },
  },
  {
    id: 'recovery-actions',
    category: 'recovery',
    title: '1-Click Recovery & Unblocking',
    badge: 'Allow Once · +100c · +$5',
    badgeStyle: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    icon: <PlusCircle className="h-4 w-4 text-emerald-400" />,
    summary:
      'Unblock a legitimate action or extend a capped session in seconds without weakening hookguard.yaml or restarting your chat.',
    bullets: [
      'Allow Once (5m): Grants a 5-minute single-use lease for that exact command, file path, or MCP target. Ask the agent to retry — the lease is consumed automatically once.',
      '+100 Calls / +$5 Budget: Extends an active or CAPPED session quota live in SQLite and clears budget_exceeded status.',
      '+ Block Rule: Converts any suspicious allowed event in a session timeline into a permanent block rule in hookguard.yaml.',
    ],
    cliSnippet: 'hookguard session extend --calls 100 --budget 5',
    targetTab: { tab: 'overview', label: 'View Recent Blocked Actions' },
  },
  {
    id: 'compact-advisor',
    category: 'context',
    title: 'Context /compact Advisor & Active Context',
    badge: '⚡ Needs /compact',
    badgeStyle: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
    icon: <Zap className="h-4 w-4 text-amber-400" />,
    summary:
      'Tracks the instantaneous Active Context window of your chat and reminds you to run /compact before latency degrades.',
    bullets: [
      'Non-blocking by design: HookGuard NEVER opens an ask/force_ask confirmation dialog for heavy context.',
      'Amber badge appears at warn_tokens (default 140K ctx) and Red badge at critical_tokens (default 200K ctx), with a 40K-token cooldown against repeat reminders.',
      'Auto-reset on /compact: Detects CHECKPOINT / compact_boundary markers or a >45% context drop (even live before your next prompt), clears the warning, and increments Compacted ×N.',
      'Subagent-aware: Ephemeral child sessions (↳ Subagent) cannot run /compact interactively, so HookGuard suppresses Needs /compact badges/banners and sends an internal wrap-up hint only at critical context.',
    ],
    targetTab: { tab: 'sessions', label: 'Inspect Session Active Context' },
  },
  {
    id: 'allow-once-leases',
    category: 'recovery',
    title: 'Single-Use Allow-Once Leases',
    badge: 'TTL Lease',
    badgeStyle: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    icon: <KeyRound className="h-4 w-4 text-sky-400" />,
    summary:
      'Short-lived, hash-matched exceptions stored in SQLite so your permanent security policy stays strict.',
    bullets: [
      'Active leases appear in a live countdown banner on Overview and in the System & Doctor lease table.',
      'Consumed on the very first matching retry or automatically invalidated when the TTL (default 5m) expires.',
      'Click Revoke at any time to cancel an unused lease immediately.',
    ],
    cliSnippet: 'hookguard allow-once --cmd "git push --force-with-lease origin feat/ui" --ttl 300',
    targetTab: { tab: 'system', label: 'Manage Allow-Once Leases' },
  },
  {
    id: 'rule-sandbox-replay',
    category: 'rules',
    title: 'Rule Sandbox (Dry-Run) & History Replay Diff',
    badge: 'Dry-Run · Replay',
    badgeStyle: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    icon: <FlaskConical className="h-4 w-4 text-indigo-400" />,
    summary:
      'Verify candidate regex, prefix, glob, MCP args_regex, and Secret DLP rules against your unsaved YAML draft before saving.',
    bullets: [
      'Rule Sandbox: Test any Shell command, File Read/Write (with canonical symlink resolution), or MCP tool call + JSON arguments.',
      'History Replay Diff: Re-evaluates up to 400 recorded SQLite tool calls against your editor draft and shows +blocked, +warned, and +allowed changes.',
      'Zod schema validation prevents malformed YAML or broken regular expressions from being written to disk.',
    ],
    cliSnippet: 'hookguard test --replay',
    targetTab: { tab: 'rules', label: 'Try Rule Sandbox & Replay' },
  },
  {
    id: 'presets-dlp-scanner',
    category: 'modes',
    title: 'Presets, Secret DLP, Output Scanner & Team Locks',
    badge: '5 Presets · DLP',
    badgeStyle: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
    icon: <BookOpen className="h-4 w-4 text-indigo-400" />,
    summary:
      'Defense-in-depth across shell commands, file reads/writes, MCP servers, and PostToolUse outputs.',
    bullets: [
      '1-Click Presets: recommended, database-safe (DROP/TRUNCATE), cloud-safe (terraform/kubectl/s3), mcp-safe, and autonomous.',
      'Secret DLP & Output Scanner: Blocks hardcoded API keys/tokens before writes or commands run, and scans tool stdout for leaked secrets or hidden prompt-injection Unicode.',
      'Team Policy Inheritance: Use "extends:" in hookguard.yaml with "locked: true" on org rules so child configs cannot override them.',
    ],
    targetTab: { tab: 'rules', label: 'Configure Presets & Guards' },
  },
  {
    id: 'loops-and-budgets',
    category: 'context',
    title: 'Loop Detection, Token Misuse & Multi-Scope Budgets',
    badge: 'Loops · USD Caps',
    badgeStyle: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    icon: <Repeat className="h-4 w-4 text-rose-400" />,
    summary:
      'Stops agents from burning tokens in failing retry loops, file thrashing, or runaway autonomous turns.',
    bullets: [
      'Catches consecutive failing commands (default 3), ping-pong command loops without file edits, and rapid single-file thrashing.',
      'Zero-Progress Token Misuse flags 15+ read/search calls burning 80K+ tokens with zero code edits.',
      'Supports per-session (session_limit_usd), daily (daily_limit_usd), project-wide (project_limit_usd), and operational turn caps (max_calls_per_session).',
    ],
    targetTab: { tab: 'alerts', label: 'Inspect Alerts & Loops' },
  },
  {
    id: 'doctor-and-cli',
    category: 'cli',
    title: 'System Doctor, Storage Pruning & CLI Cheat Sheet',
    badge: 'hookguard doctor',
    badgeStyle: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30',
    icon: <Stethoscope className="h-4 w-4 text-sky-400" />,
    summary:
      'Verify all 8 agent hook registrations, SQLite WAL health, and <50ms engine latency directly from the UI or terminal.',
    bullets: [
      'System & Doctor runs 6 live checks (Node >=22.5, PATH binary, YAML schema, agent hook files, SQLite WAL, synthetic self-test).',
      'Use 1-click retention pruning (7d / 14d / 30d / 90d) to keep ~/.hookguard/data.db compact.',
      'Export any session timeline as a clean Markdown or JSON audit report from the Session Inspector drawer.',
    ],
    cliSnippet: 'hookguard init --global\nhookguard doctor\nhookguard status\nhookguard prune --days 30',
    targetTab: { tab: 'system', label: 'Run System Diagnostics' },
  },
];

const CATEGORIES: Array<{ id: GuideCategory; label: string }> = [
  { id: 'all', label: 'All Topics' },
  { id: 'modes', label: 'Modes & Guards' },
  { id: 'recovery', label: 'Unblocking & Leases' },
  { id: 'context', label: '/compact & Budgets' },
  { id: 'rules', label: 'Sandbox & Replay' },
  { id: 'cli', label: 'Doctor & CLI' },
];

export const GuideDrawer: React.FC<GuideDrawerProps> = ({ open, onClose, onNavigateTab }) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<GuideCategory>('all');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const filteredTopics = useMemo(() => {
    const q = query.trim().toLowerCase();
    return GUIDE_TOPICS.filter((topic) => {
      if (category !== 'all' && topic.category !== category) return false;
      if (!q) return true;
      const haystack = [
        topic.title,
        topic.badge,
        topic.summary,
        ...topic.bullets,
        topic.cliSnippet ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [query, category]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        aria-label="HookGuard Interactive Quick Guide"
        className="relative z-50 flex h-full w-full max-w-2xl flex-col border-l border-border bg-canvas shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-border bg-surface px-5 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/15 text-indigo-300">
              <HelpCircle className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-100">
                  HookGuard Interactive Quick Guide
                </h2>
                <span className="rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                  v0.5.1
                </span>
              </div>
              <p className="mt-0.5 text-xs text-zinc-400">
                Searchable reference for modes, 1-click recovery, Rule Sandbox, Allow-Once leases,
                and the <code className="font-mono text-amber-300">/compact</code> advisor.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border bg-elevated p-1.5 text-zinc-400 hover:text-zinc-100 transition-colors"
            title="Close guide (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Search & Category Bar */}
        <div className="border-b border-border bg-surface/60 px-5 py-3 space-y-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search ENFORCE, Allow Once, /compact, Replay, +100 Calls, DLP..."
              aria-label="Search quick guide"
              autoFocus
              className="w-full rounded-lg border border-border bg-surface pl-8 pr-8 py-1.5 text-xs text-zinc-200 placeholder-zinc-500 focus:border-indigo-500/50 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-2 text-zinc-500 hover:text-zinc-200"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  category === cat.id
                    ? 'border-indigo-500/40 bg-indigo-500/20 text-indigo-200'
                    : 'border-border bg-elevated/40 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {/* Topic Cards */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
          {filteredTopics.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center rounded-xl border border-dashed border-border text-xs text-zinc-500 gap-2">
              <span>No guide topics matched &ldquo;{query}&rdquo;.</span>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setCategory('all');
                }}
                className="text-indigo-300 hover:underline"
              >
                Reset filters
              </button>
            </div>
          ) : (
            filteredTopics.map((topic) => (
              <article
                key={topic.id}
                className="rounded-xl border border-border bg-surface/90 p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {topic.icon}
                    <h3 className="text-xs font-semibold text-zinc-100">{topic.title}</h3>
                  </div>
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-medium ${topic.badgeStyle}`}
                  >
                    {topic.badge}
                  </span>
                </div>

                <p className="text-xs leading-relaxed text-zinc-300">{topic.summary}</p>

                <ul className="space-y-1.5 text-xs text-zinc-400 list-disc pl-4">
                  {topic.bullets.map((b, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {b}
                    </li>
                  ))}
                </ul>

                {topic.cliSnippet && (
                  <div className="flex items-start gap-2 rounded-lg border border-border bg-[#0c0c0f] px-3 py-2 font-mono text-[11px] text-zinc-300">
                    <Terminal className="h-3.5 w-3.5 text-zinc-500 shrink-0 mt-0.5" />
                    <pre className="whitespace-pre-wrap overflow-x-auto">{topic.cliSnippet}</pre>
                  </div>
                )}

                {topic.targetTab && (
                  <div className="pt-1 flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        onNavigateTab(topic.targetTab!.tab);
                        onClose();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-300 hover:bg-indigo-500/20 transition-colors"
                    >
                      <span>{topic.targetTab.label}</span>
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </article>
            ))
          )}
        </div>

        {/* Footer tip */}
        <div className="flex items-center justify-between border-t border-border bg-surface px-5 py-2.5 text-[11px] text-zinc-500">
          <span>
            Tip: Press <kbd className="rounded border border-border bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">?</kbd> anywhere in the dashboard to toggle this guide.
          </span>
          <span className="font-mono">{filteredTopics.length} topics</span>
        </div>
      </aside>
    </div>
  );
};

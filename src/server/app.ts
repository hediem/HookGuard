import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import type { ActionType, NormalizedHookEvent } from '../adapters/types.js';
import { runDoctorDiagnostics } from '../commands/doctor.js';
import type { ReplayChange } from '../commands/test.js';
import { DEFAULT_CONFIG_YAML, getDefaultConfig } from '../config/defaults.js';
import {
  findConfigFile,
  loadConfig,
  resolveWritableConfigPath,
} from '../config/loader.js';
import {
  HookGuardConfigSchema,
  type HookGuardConfig,
  type RuleConfig,
} from '../config/schema.js';
import { parseConfigYaml } from '../config/yaml-parser.js';
import { evaluateContextAdvisor } from '../engine/context-advisor.js';
import { evaluateHookEvent } from '../engine/evaluator.js';
import { getCandidateFilePaths, resolveCanonicalPath } from '../engine/rules.js';
import { parseActiveContextFromJsonl } from '../engine/usage-ingestor.js';
import { openDatabase, resolveDatabasePath } from '../storage/db.js';
import {
  HookGuardRepository,
  type AlertRecord,
  type EnrichedAlertRecord,
  type SessionRecord,
  type ToolEventRecord,
} from '../storage/repository.js';
import {
  enrichSessionsWithAntigravityTitles,
  lookupAntigravityConversationTitles,
  resolveAntigravityTranscriptPath,
  searchAntigravityConversationIdsByTitle,
} from '../utils/antigravity-titles.js';

export interface DashboardServerOptions {
  host: string;
  port: number;
  configPath?: string;
  cwd: string;
  dbPath?: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const PATCHABLE_FEATURES = new Set([
  'secret_dlp',
  'loop_detection',
  'token_misuse',
  'workspace_jail',
  'output_scanner',
  'context_advisor',
  'concurrency_guard',
  'bloat_detection',
]);

const VALID_PRESETS = new Set([
  'recommended',
  'autonomous',
  'database-safe',
  'cloud-safe',
  'mcp-safe',
]);

function resolveUiDistDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, 'ui'),
    path.resolve(currentDir, '../ui'),
    path.resolve(currentDir, '../../dist/ui'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return candidates[0];
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function parseHostHeader(rawHost: string): { hostname: string; port: number | null } | null {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return null;

  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return null;
    const ipv6Host = trimmed.slice(0, closeIdx + 1);
    const rest = trimmed.slice(closeIdx + 1);
    if (!rest) return { hostname: ipv6Host, port: null };
    if (!rest.startsWith(':')) return null;
    const portStr = rest.slice(1);
    if (!/^\d{1,5}$/.test(portStr)) return null;
    const port = Number(portStr);
    if (port < 1 || port > 65535) return null;
    return { hostname: ipv6Host, port };
  }

  const parts = trimmed.split(':');
  if (parts.length > 2) return null;
  const hostname = parts[0];
  if (!hostname || /[/?#@\s\\]/.test(hostname)) return null;
  if (parts.length === 1) return { hostname, port: null };
  const portStr = parts[1];
  if (!/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (port < 1 || port > 65535) return null;
  return { hostname, port };
}

function buildAllowedHosts(configuredHost: string): Set<string> {
  const set = new Set<string>(['127.0.0.1', 'localhost', '[::1]', '::1']);
  const norm = configuredHost.trim().toLowerCase();
  if (norm && norm !== '0.0.0.0' && norm !== '::') {
    set.add(norm);
    if (norm.startsWith('[') && norm.endsWith(']')) {
      set.add(norm.slice(1, -1));
    } else if (norm.includes(':')) {
      set.add(`[${norm}]`);
    }
  }
  return set;
}

function validateApiRequestSecurity(
  req: http.IncomingMessage,
  options: DashboardServerOptions,
  activePort: number,
): string | null {
  const allowedHosts = buildAllowedHosts(options.host);

  // 1. Host header validation (DNS-rebinding protection)
  const rawHost = typeof req.headers.host === 'string' ? req.headers.host : '';
  const parsedHost = parseHostHeader(rawHost);
  if (!parsedHost || !allowedHosts.has(parsedHost.hostname)) {
    return 'Forbidden: invalid Host header.';
  }
  if (parsedHost.port !== null && activePort > 0 && parsedHost.port !== activePort) {
    return 'Forbidden: Host header port mismatch.';
  }

  // 2. Origin header validation (cross-origin browser rejection)
  if (req.headers.origin !== undefined) {
    const rawOrigin = Array.isArray(req.headers.origin)
      ? req.headers.origin[0] ?? ''
      : req.headers.origin;
    const trimmedOrigin = rawOrigin.trim();
    if (!trimmedOrigin || trimmedOrigin.toLowerCase() === 'null') {
      return 'Forbidden: untrusted Origin header.';
    }
    let originUrl: URL;
    try {
      originUrl = new URL(trimmedOrigin);
    } catch {
      return 'Forbidden: malformed Origin header.';
    }
    if (originUrl.protocol !== 'http:') {
      return 'Forbidden: Origin protocol must be http.';
    }
    if (!allowedHosts.has(originUrl.hostname.toLowerCase())) {
      return 'Forbidden: foreign Origin rejected.';
    }
    const originPort = originUrl.port ? Number(originUrl.port) : 80;
    if (activePort > 0 && originPort !== activePort) {
      return 'Forbidden: Origin port mismatch.';
    }
  }

  // 3. Mutating endpoint CSRF & Content-Type protection
  const method = (req.method ?? 'GET').toUpperCase();
  if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
    const hgHeader = req.headers['x-hookguard-request'];
    const hgVal = Array.isArray(hgHeader) ? hgHeader[0] : hgHeader;
    if (String(hgVal ?? '').trim() !== '1') {
      return 'Forbidden: missing required X-HookGuard-Request header.';
    }

    const contentType = String(req.headers['content-type'] ?? '').trim();
    const contentLength = Number(req.headers['content-length'] ?? '0');
    const hasBody =
      method === 'POST' ||
      method === 'PUT' ||
      contentLength > 0 ||
      Boolean(req.headers['transfer-encoding']) ||
      contentType.length > 0;

    if (hasBody && !/^application\/json\b/i.test(contentType)) {
      return 'Forbidden: mutating requests require Content-Type: application/json.';
    }
  }

  return null;
}

function enrichAlertsWithAntigravityTitles(alerts: EnrichedAlertRecord[]): EnrichedAlertRecord[] {
  const agIds = alerts
    .filter((a) => a.session_agent === 'antigravity')
    .map((a) => a.session_id);
  if (agIds.length === 0) return alerts;

  const titleMap = lookupAntigravityConversationTitles(agIds);
  if (titleMap.size === 0) return alerts;

  return alerts.map((a) => {
    if (a.session_agent !== 'antigravity') return a;
    const official = titleMap.get(a.session_id);
    if (!official || official === a.session_title) return a;
    return { ...a, session_title: official };
  });
}

function formatSessionAuditMarkdown(
  session: SessionRecord,
  events: ToolEventRecord[],
  alerts: AlertRecord[],
): string {
  const lines: string[] = [];
  lines.push(`# HookGuard Session Audit Report: \`${session.id}\``);
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| :--- | :--- |');
  if (session.title) {
    lines.push(`| Title | ${session.title.replace(/\|/g, '\\|')} |`);
  }
  lines.push(`| Agent | \`${session.agent}\` |`);
  lines.push(`| Workspace | \`${session.workspace_path}\` |`);
  lines.push(`| Status | \`${session.status}\` |`);
  lines.push(`| Total Tool Calls | ${session.total_calls} |`);
  lines.push(`| Blocked / Warned | ${session.blocked_calls} / ${session.warned_calls} |`);
  lines.push(`| Loop Alerts | ${session.loop_alerts} |`);
  lines.push(
    `| Spend (${session.usage_source ?? 'estimated'}) | $${session.estimated_cost_usd.toFixed(4)} / $${session.budget_limit_usd.toFixed(2)} |`,
  );
  if ((session.active_context_tokens ?? 0) > 0 || (session.compact_count ?? 0) > 0) {
    lines.push(
      `| Active Context | ${(session.active_context_tokens ?? 0).toLocaleString('en-US')} tokens (Compacted ×${session.compact_count ?? 0}) |`,
    );
  }
  lines.push(`| Started | ${new Date(session.started_at).toISOString()} |`);
  lines.push(`| Last Updated | ${new Date(session.updated_at).toISOString()} |`);
  lines.push('');

  lines.push(`## Alerts (${alerts.length})`);
  if (alerts.length === 0) {
    lines.push('_No alerts recorded._');
  } else {
    for (const a of alerts) {
      lines.push(
        `- **[${a.severity.toUpperCase()}]** \`${a.type}\` (\`${a.rule_id ?? '-'}\`): ${a.message}`,
      );
    }
  }
  lines.push('');

  lines.push(`## Tool Timeline (${events.length})`);
  if (events.length === 0) {
    lines.push('_No tool events recorded._');
  } else {
    lines.push('| Time | Decision | Tool | Action | Target | Rule |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const ev of events) {
      const safeTarget = ev.target.replace(/\|/g, '\\|').slice(0, 120);
      lines.push(
        `| ${new Date(ev.created_at).toISOString()} | \`${ev.decision}\` | \`${ev.tool_name}\` | \`${ev.action_type}\` | \`${safeTarget}\` | \`${ev.matched_rule_id ?? '-'}\` |`,
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}

function buildRuleFromEvent(body: Record<string, unknown>): RuleConfig {
  const actionType = typeof body.actionType === 'string' ? body.actionType : 'shell';
  const target = typeof body.target === 'string' ? body.target.trim() : '';
  if (!target) {
    throw new Error('Field "target" is required to create a rule.');
  }

  const slug = target
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const id =
    typeof body.ruleId === 'string' && body.ruleId.trim().length > 0
      ? body.ruleId.trim()
      : `custom-block-${slug || Date.now()}`;

  const message =
    typeof body.message === 'string' && body.message.trim().length > 0
      ? body.message.trim()
      : `Blocked by custom HookGuard rule (${id}).`;

  if (actionType === 'file_read' || actionType === 'file_write') {
    const normalized = target.replace(/\\/g, '/');
    return {
      id,
      description: `Block ${actionType} on ${normalized}`,
      enabled: true,
      target: actionType,
      match: { glob: normalized, case_sensitive: false },
      action: 'block',
      message,
    };
  }

  if (actionType === 'mcp') {
    return {
      id,
      description: `Block MCP tool "${target}"`,
      enabled: true,
      target: 'mcp',
      match: { glob: target, case_sensitive: false },
      action: 'block',
      message,
    };
  }

  return {
    id,
    description: `Block shell command prefix "${target.slice(0, 60)}"`,
    enabled: true,
    target: 'command',
    match: { prefix: target, case_sensitive: false },
    action: 'block',
    message,
  };
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function displayPath(p: string): string {
  const home = os.homedir();
  if (p.toLowerCase().startsWith(home.toLowerCase())) {
    return `~${p.slice(home.length).replace(/\\/g, '/')}`;
  }
  return p;
}

function redactHomeInText(text: string): string {
  const home = os.homedir();
  if (!home) return text;
  const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(escaped, 'gi'), '~').replace(/~\\+/g, '~/');
}

function getFileMtimeMs(filePath: string | null): number {
  if (!filePath) return 0;
  try {
    return Math.trunc(fs.statSync(filePath).mtimeMs);
  } catch {
    return 0;
  }
}

function statFingerprintPart(filePath: string | null): string {
  if (!filePath) return '0:0';
  try {
    const st = fs.statSync(filePath);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return '0:0';
  }
}

function getSqliteTotalBytes(dbPath: string): number {
  let total = 0;
  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (fs.existsSync(candidate)) {
        total += fs.statSync(candidate).size;
      }
    } catch {
      // ignore transient stat errors
    }
  }
  return total;
}

function getLocalStartOfDayMs(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

async function loadConfigSafe(cwd: string, explicitPath?: string) {
  const activePath = explicitPath ? path.resolve(explicitPath) : findConfigFile(cwd);
  const resolvedPath = activePath && fs.existsSync(activePath) ? activePath : null;
  const mtimeMs = getFileMtimeMs(resolvedPath);
  try {
    const { config, configPath } = await loadConfig(cwd, explicitPath);
    return { config, configPath, mtimeMs: getFileMtimeMs(configPath), parseError: undefined };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid YAML configuration';
    return { config: getDefaultConfig(), configPath: resolvedPath, mtimeMs, parseError: message };
  }
}

function buildOverviewResponse(
  repo: HookGuardRepository,
  config: HookGuardConfig,
  configPath: string | null,
  configMtimeMs: number,
  resolvedDbPath: string,
  activeAllowOnceCount: number,
) {
  const startOfDayMs = getLocalStartOfDayMs();
  const dailySpentUsd = repo.getDailySpendUsd(startOfDayMs);
  const dailyExtraUsd = config.budget.daily_limit_usd
    ? repo.getDailyExtraBudgetUsd(startOfDayMs)
    : 0;
  return {
    overview: repo.getOverviewStats(),
    mode: config.mode,
    configPath: configPath ? displayPath(configPath) : null,
    configMtimeMs,
    dbPath: displayPath(resolvedDbPath),
    budgetLimitUsd: config.budget.session_limit_usd,
    dailySpentUsd,
    dailyLimitUsd: config.budget.daily_limit_usd
      ? Number((config.budget.daily_limit_usd + dailyExtraUsd).toFixed(4))
      : null,
    projectLimitUsd: config.budget.project_limit_usd ?? null,
    maxCallsPerSession: config.budget.max_calls_per_session ?? null,
    activeAllowOnceCount,
    contextAdvisor: {
      enabled: config.context_advisor.enabled,
      warnTokens: config.context_advisor.warn_tokens,
      criticalTokens: config.context_advisor.critical_tokens,
      cooldownTokens: config.context_advisor.cooldown_tokens,
    },
  };
}

const MAX_TRACKED_TRANSCRIPTS = 10;

function resolveSessionTranscriptPath(session: SessionRecord): string | null {
  if (session.transcript_path && session.transcript_path.trim()) {
    return session.transcript_path.trim();
  }
  if (session.agent === 'antigravity') {
    return resolveAntigravityTranscriptPath(session.id);
  }
  return null;
}

export function createDashboardServer(options: DashboardServerOptions): http.Server {
  const uiDir = resolveUiDistDir();
  const transcriptStatCache = new Map<string, string>();
  let trackedTranscriptPaths: string[] = [];

  const syncSessionsContextFromTranscripts = (
    repo: HookGuardRepository,
    sessions: SessionRecord[],
    config: HookGuardConfig,
    updateTrackedPaths = false,
  ): void => {
    const nextTracked: string[] = [];
    const candidates = sessions.slice(0, MAX_TRACKED_TRANSCRIPTS);

    for (const session of candidates) {
      const transcriptPath = resolveSessionTranscriptPath(session);
      if (!transcriptPath) continue;

      if (updateTrackedPaths && nextTracked.length < MAX_TRACKED_TRANSCRIPTS) {
        nextTracked.push(transcriptPath);
      }

      const statSig = statFingerprintPart(transcriptPath);
      if (statSig === '0:0') continue;

      const prevActive = session.active_context_tokens ?? 0;
      const prevCompact = session.compact_count ?? 0;
      const prevWarn = session.last_compact_warn_tokens ?? 0;
      const prevMarker = session.last_compact_marker ?? null;
      const cacheKey = `${transcriptPath}|${statSig}|${prevActive}|${prevCompact}|${prevWarn}|${prevMarker ?? ''}`;

      if (transcriptStatCache.get(session.id) === cacheKey) {
        continue;
      }

      const snapshot = parseActiveContextFromJsonl(transcriptPath);
      if (!snapshot) {
        transcriptStatCache.set(session.id, cacheKey);
        continue;
      }

      const evalRes = evaluateContextAdvisor({
        config: config.context_advisor,
        snapshot,
        previousActiveTokens: prevActive,
        previousCompactCount: prevCompact,
        previousLastWarnTokens: prevWarn,
        previousCompactMarker: prevMarker,
        fallbackStepTokens: 0,
        projectedCallCount: session.total_calls,
        canEmitAdvisory: false,
      });

      const changed =
        evalRes.activeContextTokens !== prevActive ||
        evalRes.compactCount !== prevCompact ||
        evalRes.lastCompactWarnTokens !== prevWarn ||
        evalRes.lastCompactMarker !== prevMarker ||
        !session.transcript_path;

      if (changed) {
        repo.syncSessionContextState(
          session.id,
          {
            activeContextTokens: evalRes.activeContextTokens,
            compactCount: evalRes.compactCount,
            lastCompactWarnTokens: evalRes.lastCompactWarnTokens,
            lastCompactMarker: evalRes.lastCompactMarker,
          },
          transcriptPath,
        );
        session.active_context_tokens = evalRes.activeContextTokens;
        session.compact_count = evalRes.compactCount;
        session.last_compact_warn_tokens = evalRes.lastCompactWarnTokens;
        session.last_compact_marker = evalRes.lastCompactMarker;
        session.transcript_path = transcriptPath;
      }

      const nextCacheKey = `${transcriptPath}|${statSig}|${session.active_context_tokens ?? 0}|${session.compact_count ?? 0}|${session.last_compact_warn_tokens ?? 0}|${session.last_compact_marker ?? ''}`;
      transcriptStatCache.set(session.id, nextCacheKey);
    }

    if (updateTrackedPaths) {
      trackedTranscriptPaths = nextTracked;
    }

    if (transcriptStatCache.size > 200) {
      transcriptStatCache.clear();
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname;

      const addr = server.address();
      const boundPort =
        typeof addr === 'object' && addr !== null && typeof addr.port === 'number' ? addr.port : 0;
      const activePort = boundPort || req.socket.localPort || options.port;

      if (pathname.startsWith('/api/')) {
        const securityError = validateApiRequestSecurity(req, options, activePort);
        if (securityError) {
          sendJson(res, 403, { error: securityError });
          return;
        }
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      if (pathname === '/api/stream' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        const resolvedDbPath = resolveDatabasePath(options.dbPath);
        const writableConfigPath = resolveWritableConfigPath(options.cwd, options.configPath);

        const computeDiskFingerprint = (): string => {
          const activeConfigPath = options.configPath
            ? path.resolve(options.configPath)
            : findConfigFile(options.cwd);
          const transcriptParts = trackedTranscriptPaths.map(
            (tp) => `${tp}:${statFingerprintPart(tp)}`,
          );
          return [
            statFingerprintPart(resolvedDbPath),
            statFingerprintPart(`${resolvedDbPath}-wal`),
            statFingerprintPart(`${resolvedDbPath}-shm`),
            activeConfigPath ?? 'none',
            statFingerprintPart(activeConfigPath),
            statFingerprintPart(writableConfigPath),
            ...transcriptParts,
          ].join('|');
        };

        let revision = 0;

        const buildSnapshot = async () => {
          const streamDb = openDatabase(options.dbPath);
          try {
            const streamRepo = new HookGuardRepository(streamDb);
            const { config, configPath, mtimeMs: configMtimeMs } = await loadConfigSafe(
              options.cwd,
              options.configPath,
            );
            const rawSessions = streamRepo.listSessions(25);
            syncSessionsContextFromTranscripts(streamRepo, rawSessions, config, true);
            const sessions = enrichSessionsWithAntigravityTitles(rawSessions);
            const allowOnceGrants = streamRepo.listActiveAllowOnceGrants();
            const overviewPayload = buildOverviewResponse(
              streamRepo,
              config,
              configPath,
              configMtimeMs,
              resolvedDbPath,
              allowOnceGrants.length,
            );
            const projects = streamRepo.listProjectRollups(20);
            const alertsPage = streamRepo.listAlertsPaginated({ limit: 50, offset: 0 });
            const alerts = enrichAlertsWithAntigravityTitles(alertsPage.alerts);
            const blockedEvents = streamRepo.listToolEvents({ decision: 'block', limit: 20 });

            const sessionDigest = sessions
              .slice(0, MAX_TRACKED_TRANSCRIPTS)
              .map(
                (s) =>
                  `${s.id}@${s.updated_at}@${s.extra_calls ?? 0}@${s.budget_limit_usd}@${s.active_context_tokens ?? 0}@${s.compact_count ?? 0}@${s.is_subagent ?? 0}`,
              )
              .join(',');

            const signature = [
              overviewPayload.overview.totalSessions,
              overviewPayload.overview.totalCalls,
              overviewPayload.overview.blockedCalls,
              overviewPayload.overview.warnedCalls,
              overviewPayload.overview.loopAlerts,
              alerts[0]?.id ?? 0,
              alertsPage.total,
              sessionDigest,
              allowOnceGrants.length,
              allowOnceGrants[0]?.id ?? 0,
              configPath ?? 'default',
              configMtimeMs,
              config.mode,
              config.budget.session_limit_usd,
              config.budget.daily_limit_usd ?? 'none',
              config.budget.max_calls_per_session ?? 'none',
              config.context_advisor.enabled,
              config.context_advisor.warn_tokens,
              config.context_advisor.critical_tokens,
              config.presets.join(','),
              config.rules.length,
            ].join(':');

            revision += 1;

            return {
              signature,
              nextLeaseExpiryMs: allowOnceGrants[0]?.expires_at ?? 0,
              payload: {
                revision,
                overview: overviewPayload,
                sessions,
                projects,
                alerts,
                alertTypeCounts: alertsPage.typeCounts,
                totalAlerts: alertsPage.total,
                blockedEvents,
                allowOnceGrants,
              },
            };
          } finally {
            streamDb.close();
          }
        };

        let lastDiskFingerprint = '';
        let lastSignature = '';
        let nextLeaseExpiryMs = 0;

        try {
          const initial = await buildSnapshot();
          lastDiskFingerprint = computeDiskFingerprint();
          lastSignature = initial.signature;
          nextLeaseExpiryMs = initial.nextLeaseExpiryMs;
          res.write(`event: snapshot\ndata: ${JSON.stringify(initial.payload)}\n\n`);
        } catch {
          res.write(`event: error\ndata: ${JSON.stringify({ error: 'Failed to load snapshot' })}\n\n`);
        }

        const pollTimer = setInterval(async () => {
          if (res.writableEnded) return;
          try {
            const currentFingerprint = computeDiskFingerprint();
            const leaseExpired = nextLeaseExpiryMs > 0 && Date.now() >= nextLeaseExpiryMs;
            // Zero-CPU idle path: do not open SQLite unless DB/WAL/YAML changed or an active lease expired
            if (currentFingerprint === lastDiskFingerprint && !leaseExpired) {
              return;
            }
            lastDiskFingerprint = currentFingerprint;
            const next = await buildSnapshot();
            nextLeaseExpiryMs = next.nextLeaseExpiryMs;
            if (next.signature !== lastSignature && !res.writableEnded) {
              lastSignature = next.signature;
              res.write(`event: update\ndata: ${JSON.stringify(next.payload)}\n\n`);
            }
          } catch {
            // Keep stream alive across transient SQLite busy states
          }
        }, 1500);

        const pingTimer = setInterval(() => {
          if (!res.writableEnded) {
            res.write(': ping\n\n');
          }
        }, 15000);

        req.on('close', () => {
          clearInterval(pollTimer);
          clearInterval(pingTimer);
        });
        return;
      }

      if (pathname.startsWith('/api/')) {
        const resolvedDbPath = resolveDatabasePath(options.dbPath);
        const db = openDatabase(options.dbPath);
        try {
          const repo = new HookGuardRepository(db);

          if (pathname === '/api/overview' && req.method === 'GET') {
            const { config, configPath, mtimeMs: configMtimeMs } = await loadConfigSafe(
              options.cwd,
              options.configPath,
            );
            const activeGrants = repo.listActiveAllowOnceGrants();
            sendJson(
              res,
              200,
              buildOverviewResponse(
                repo,
                config,
                configPath,
                configMtimeMs,
                resolvedDbPath,
                activeGrants.length,
              ),
            );
            return;
          }

          if (pathname === '/api/sessions' && req.method === 'GET') {
            const limit = Number(url.searchParams.get('limit') ?? '50');
            const offset = Number(url.searchParams.get('offset') ?? '0');
            const search = url.searchParams.get('search') ?? undefined;
            const project = url.searchParams.get('project') ?? undefined;
            const agent = url.searchParams.get('agent') ?? undefined;
            const status = url.searchParams.get('status') ?? undefined;
            const matchingSessionIds = search?.trim()
              ? searchAntigravityConversationIdsByTitle(search)
              : undefined;

            const page = repo.listSessionsPaginated({
              limit,
              offset,
              search,
              project,
              agent,
              status,
              matchingSessionIds,
            });
            if (offset === 0 && page.sessions.length > 0) {
              const { config } = await loadConfigSafe(options.cwd, options.configPath);
              syncSessionsContextFromTranscripts(repo, page.sessions, config, !search && !project && !agent && !status);
            }
            sendJson(res, 200, {
              ...page,
              sessions: enrichSessionsWithAntigravityTitles(page.sessions),
            });
            return;
          }

          if (pathname === '/api/projects' && req.method === 'GET') {
            const limit = Number(url.searchParams.get('limit') ?? '20');
            const offset = Number(url.searchParams.get('offset') ?? '0');
            sendJson(res, 200, repo.listProjectRollupsPaginated({ limit, offset }));
            return;
          }

          const extendMatch = /^\/api\/sessions\/([^/]+)\/extend$/.exec(pathname);
          if (extendMatch && req.method === 'POST') {
            const sessionId = decodeURIComponent(extendMatch[1]);
            const body = await readJsonBody(req);
            const addCalls =
              typeof body.addCalls === 'number' ? Math.max(0, Math.trunc(body.addCalls)) : 0;
            const addBudgetUsd =
              typeof body.addBudgetUsd === 'number' ? Math.max(0, Number(body.addBudgetUsd)) : 0;

            if (addCalls === 0 && addBudgetUsd === 0) {
              sendJson(res, 400, { error: 'Specify positive addCalls and/or addBudgetUsd.' });
              return;
            }

            const updated = repo.extendSession({ sessionId, addCalls, addBudgetUsd });
            if (!updated) {
              sendJson(res, 404, { error: `Session "${sessionId}" not found.` });
              return;
            }
            const enriched = enrichSessionsWithAntigravityTitles([updated])[0];
            sendJson(res, 200, { ok: true, session: enriched });
            return;
          }

          const exportMatch = /^\/api\/sessions\/([^/]+)\/export$/.exec(pathname);
          if (exportMatch && req.method === 'GET') {
            const sessionId = decodeURIComponent(exportMatch[1]);
            const rawSession = repo.getSession(sessionId);
            if (!rawSession) {
              sendJson(res, 404, { error: `Session "${sessionId}" not found.` });
              return;
            }
            const { config } = await loadConfigSafe(options.cwd, options.configPath);
            syncSessionsContextFromTranscripts(repo, [rawSession], config, false);
            const session = enrichSessionsWithAntigravityTitles([rawSession])[0];
            const events = repo.listToolEvents({ sessionId, limit: 500 });
            const alerts = repo.listAlerts({ sessionId, limit: 200 });
            const format = url.searchParams.get('format') ?? 'md';
            const safeFilename = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_');

            if (format === 'json') {
              const payload = JSON.stringify(
                { exportedAt: new Date().toISOString(), session, alerts, events },
                null,
                2,
              );
              res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Disposition': `attachment; filename="hookguard-session-${safeFilename}.json"`,
                'Cache-Control': 'no-store',
              });
              res.end(payload);
              return;
            }

            const md = formatSessionAuditMarkdown(session, events, alerts);
            res.writeHead(200, {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Content-Disposition': `attachment; filename="hookguard-session-${safeFilename}.md"`,
              'Cache-Control': 'no-store',
            });
            res.end(md);
            return;
          }

          const singleSessionMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
          if (singleSessionMatch && req.method === 'GET') {
            const sessionId = decodeURIComponent(singleSessionMatch[1]);
            const rawSession = repo.getSession(sessionId);
            if (!rawSession) {
              sendJson(res, 404, { error: `Session "${sessionId}" not found.` });
              return;
            }
            const { config } = await loadConfigSafe(options.cwd, options.configPath);
            syncSessionsContextFromTranscripts(repo, [rawSession], config, false);
            const session = enrichSessionsWithAntigravityTitles([rawSession])[0];
            sendJson(res, 200, { session });
            return;
          }

          if (singleSessionMatch && req.method === 'DELETE') {
            const sessionId = decodeURIComponent(singleSessionMatch[1]);
            const deleted = repo.deleteSession(sessionId);
            if (!deleted) {
              sendJson(res, 404, { error: `Session "${sessionId}" not found.` });
              return;
            }
            sendJson(res, 200, { ok: true, deletedId: sessionId });
            return;
          }

          if (pathname === '/api/allow-once' && req.method === 'GET') {
            sendJson(res, 200, { grants: repo.listActiveAllowOnceGrants() });
            return;
          }

          if (pathname === '/api/allow-once' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const rawAction = typeof body.actionType === 'string' ? body.actionType : 'shell';
            const actionType =
              rawAction === 'file_read' ||
              rawAction === 'file_write' ||
              rawAction === 'mcp' ||
              rawAction === 'other'
                ? rawAction
                : 'shell';
            const target = typeof body.target === 'string' ? body.target.trim() : '';
            if (!target) {
              sendJson(res, 400, { error: 'Field "target" is required.' });
              return;
            }
            const ttlSeconds =
              typeof body.ttlSeconds === 'number' && body.ttlSeconds > 0 ? body.ttlSeconds : 300;
            const ruleId = typeof body.ruleId === 'string' ? body.ruleId : undefined;

            const grant = repo.createAllowOnceGrant({
              actionType,
              target,
              ruleId,
              ttlSeconds,
            });
            sendJson(res, 200, { ok: true, grant });
            return;
          }

          const allowOnceIdMatch = /^\/api\/allow-once\/(\d+)$/.exec(pathname);
          if (allowOnceIdMatch && req.method === 'DELETE') {
            const grantId = Number(allowOnceIdMatch[1]);
            const revoked = repo.revokeAllowOnceGrant(grantId);
            if (!revoked) {
              sendJson(res, 404, { error: `Active lease #${grantId} not found.` });
              return;
            }
            sendJson(res, 200, { ok: true, revokedId: grantId });
            return;
          }

          if (pathname === '/api/rules/from-event' && req.method === 'POST') {
            const body = await readJsonBody(req);
            let newRule: RuleConfig;
            try {
              newRule = buildRuleFromEvent(body);
            } catch (err) {
              sendJson(res, 400, {
                error: err instanceof Error ? err.message : 'Invalid rule payload',
              });
              return;
            }

            const targetPath = resolveWritableConfigPath(options.cwd, options.configPath);
            const existingRaw = fs.existsSync(targetPath)
              ? fs.readFileSync(targetPath, 'utf8')
              : DEFAULT_CONFIG_YAML;

            const rawObj = (YAML.parse(existingRaw) as Record<string, unknown>) ?? { version: 1 };
            const existingRules = Array.isArray(rawObj.rules) ? [...rawObj.rules] : [];
            const filtered = existingRules.filter(
              (r) =>
                !(
                  typeof r === 'object' &&
                  r !== null &&
                  (r as { id?: string }).id === newRule.id
                ),
            );
            filtered.push(newRule);
            rawObj.rules = filtered;

            const validated = HookGuardConfigSchema.parse(rawObj);
            const nextYaml = YAML.stringify(rawObj);
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, nextYaml, 'utf8');

            sendJson(res, 200, {
              ok: true,
              rule: newRule,
              configPath: displayPath(targetPath),
              mtimeMs: getFileMtimeMs(targetPath),
              parsed: validated,
            });
            return;
          }

          if (pathname === '/api/rules/test' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const targetPath = resolveWritableConfigPath(options.cwd, options.configPath);

            let activeConfig: HookGuardConfig;
            let configLabel: string | null = null;
            try {
              if (typeof body.draftYaml === 'string') {
                activeConfig = parseConfigYaml(
                  body.draftYaml,
                  path.dirname(targetPath),
                  targetPath,
                );
                configLabel = '(editor draft)';
              } else {
                const loaded = await loadConfig(options.cwd, options.configPath);
                activeConfig = loaded.config;
                configLabel = loaded.configPath ? displayPath(loaded.configPath) : null;
              }
            } catch (err) {
              sendJson(res, 400, {
                error: err instanceof Error ? err.message : 'Invalid YAML draft',
              });
              return;
            }

            if (body.replay === true) {
              const maxEvents = Math.min(2000, Math.max(1, Math.trunc(Number(body.maxEvents ?? 300))));
              const limit = Math.min(200, Math.max(1, Math.trunc(Number(body.limit ?? 15))));
              const offset = Math.max(0, Math.trunc(Number(body.offset ?? 0)));
              const sessionId =
                typeof body.sessionId === 'string' && body.sessionId.trim()
                  ? body.sessionId.trim()
                  : undefined;

              const preEvents = repo.listToolEventsPaginated({
                sessionId,
                phase: 'pre',
                limit: maxEvents,
                offset: 0,
              }).events;

              const allChanges: ReplayChange[] = [];
              let newlyBlocked = 0;
              let newlyWarned = 0;
              let newlyAllowed = 0;

              for (const ev of preEvents) {
                const normalized: NormalizedHookEvent = {
                  agent: 'generic',
                  phase: 'pre',
                  sessionId: ev.session_id,
                  toolName: ev.tool_name,
                  actionType: ev.action_type as ActionType,
                  target: ev.target,
                  cwd: options.cwd,
                  rawInputChars: ev.target.length,
                  rawOutputChars: 0,
                  isError: ev.is_error === 1,
                  timestamp: ev.created_at,
                };

                const evaluated = evaluateHookEvent(normalized, activeConfig, {
                  recentEvents: [],
                  sessionSpentUsd: 0,
                  sessionAlreadyWarned: false,
                });

                const newRuleId = evaluated.matchedRuleId ?? null;
                if (evaluated.decision !== ev.decision || newRuleId !== ev.matched_rule_id) {
                  if (evaluated.decision === 'block' && ev.decision !== 'block') newlyBlocked += 1;
                  if (evaluated.decision === 'warn' && ev.decision !== 'warn') newlyWarned += 1;
                  if (evaluated.decision === 'allow' && ev.decision !== 'allow') newlyAllowed += 1;

                  allChanges.push({
                    eventId: ev.id,
                    sessionId: ev.session_id,
                    actionType: ev.action_type,
                    target: ev.target,
                    oldDecision: ev.decision,
                    newDecision: evaluated.decision,
                    oldRuleId: ev.matched_rule_id,
                    newRuleId,
                    reason: evaluated.reason,
                  });
                }
              }

              sendJson(res, 200, {
                mode: activeConfig.mode,
                configPath: configLabel,
                totalReplayed: preEvents.length,
                unchanged: preEvents.length - allChanges.length,
                changedCount: allChanges.length,
                newlyBlocked,
                newlyWarned,
                newlyAllowed,
                changes: allChanges.slice(offset, offset + limit),
                totalChanges: allChanges.length,
                limit,
                offset,
              });
              return;
            }

            const rawAction = typeof body.actionType === 'string' ? body.actionType : 'shell';
            const actionType: ActionType =
              rawAction === 'file_read' || rawAction === 'file_write' || rawAction === 'mcp'
                ? rawAction
                : 'shell';
            const target = typeof body.target === 'string' ? body.target.trim() : '';
            if (!target) {
              sendJson(res, 400, { error: 'Field "target" is required.' });
              return;
            }
            const argsJson =
              typeof body.argsJson === 'string' && body.argsJson.trim()
                ? body.argsJson.trim()
                : undefined;

            const event: NormalizedHookEvent = {
              agent: 'generic',
              phase: 'pre',
              sessionId: 'rule-test-dry-run',
              toolName:
                actionType === 'shell'
                  ? 'Bash'
                  : actionType === 'mcp'
                    ? 'call_mcp_tool'
                    : actionType === 'file_write'
                      ? 'write_file'
                      : 'read_file',
              actionType,
              target,
              contentPreview: argsJson,
              cwd: options.cwd,
              rawInputChars: target.length + (argsJson?.length ?? 0),
              rawOutputChars: 0,
              isError: false,
              timestamp: Date.now(),
            };

            const isFileAction = actionType === 'file_read' || actionType === 'file_write';
            const canonicalPath = isFileAction
              ? resolveCanonicalPath(target, options.cwd)
              : undefined;
            const candidatePaths = isFileAction
              ? getCandidateFilePaths(target, options.cwd)
              : undefined;

            const evalResult = evaluateHookEvent(event, activeConfig, {
              recentEvents: [],
              sessionSpentUsd: 0,
              sessionAlreadyWarned: false,
            });

            sendJson(res, 200, {
              mode: activeConfig.mode,
              configPath: configLabel,
              actionType,
              target,
              canonicalPath,
              candidatePaths,
              decision: evalResult.decision,
              matchedRuleId: evalResult.matchedRuleId ?? null,
              reason: evalResult.reason ?? null,
              alerts: evalResult.alerts,
            });
            return;
          }

          if (pathname === '/api/events' && req.method === 'GET') {
            const sessionId = url.searchParams.get('sessionId') ?? undefined;
            const decision = url.searchParams.get('decision') ?? undefined;
            const phase = url.searchParams.get('phase') ?? undefined;
            const search = url.searchParams.get('search') ?? undefined;
            const limit = Number(url.searchParams.get('limit') ?? '100');
            const offset = Number(url.searchParams.get('offset') ?? '0');

            sendJson(
              res,
              200,
              repo.listToolEventsPaginated({
                sessionId,
                decision,
                phase,
                search,
                limit,
                offset,
              }),
            );
            return;
          }

          if (pathname === '/api/alerts' && req.method === 'GET') {
            const sessionId = url.searchParams.get('sessionId') ?? undefined;
            const type = url.searchParams.get('type') ?? undefined;
            const severity = url.searchParams.get('severity') ?? undefined;
            const search = url.searchParams.get('search') ?? undefined;
            const project = url.searchParams.get('project') ?? undefined;
            const agent = url.searchParams.get('agent') ?? undefined;
            const limit = Number(url.searchParams.get('limit') ?? '100');
            const offset = Number(url.searchParams.get('offset') ?? '0');
            const matchingSessionIds = search?.trim()
              ? searchAntigravityConversationIdsByTitle(search)
              : undefined;

            const page = repo.listAlertsPaginated({
              sessionId,
              type,
              severity,
              search,
              project,
              agent,
              limit,
              offset,
              matchingSessionIds,
            });
            sendJson(res, 200, {
              ...page,
              alerts: enrichAlertsWithAntigravityTitles(page.alerts),
            });
            return;
          }

          if (pathname === '/api/config' && req.method === 'GET') {
            const { config, configPath, mtimeMs, parseError } = await loadConfigSafe(
              options.cwd,
              options.configPath,
            );
            const writablePath = resolveWritableConfigPath(options.cwd, options.configPath);
            const rawYaml =
              configPath && fs.existsSync(configPath)
                ? fs.readFileSync(configPath, 'utf8')
                : DEFAULT_CONFIG_YAML;
            sendJson(res, 200, {
              configPath: displayPath(configPath ?? writablePath),
              exists: Boolean(configPath),
              mtimeMs,
              parseError,
              rawYaml,
              parsed: config,
            });
            return;
          }

          if (pathname === '/api/config' && req.method === 'PUT') {
            const body = await readJsonBody(req);
            if (typeof body.rawYaml !== 'string') {
              sendJson(res, 400, { error: 'Expected string field "rawYaml".' });
              return;
            }

            const targetPath = resolveWritableConfigPath(options.cwd, options.configPath);

            let parsed;
            try {
              parsed = parseConfigYaml(body.rawYaml, path.dirname(targetPath), targetPath);
            } catch (err) {
              const message = err instanceof Error ? err.message : 'Invalid YAML configuration';
              sendJson(res, 400, { error: message });
              return;
            }

            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, body.rawYaml, 'utf8');

            sendJson(res, 200, {
              ok: true,
              configPath: displayPath(targetPath),
              mtimeMs: getFileMtimeMs(targetPath),
              parsed,
            });
            return;
          }

          if (pathname === '/api/config/patch' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const targetPath = resolveWritableConfigPath(options.cwd, options.configPath);
            const { config: currentConfig, configPath: activeConfigPath } = await loadConfigSafe(
              options.cwd,
              options.configPath,
            );

            const seedRaw = fs.existsSync(targetPath)
              ? fs.readFileSync(targetPath, 'utf8')
              : activeConfigPath && fs.existsSync(activeConfigPath)
                ? fs.readFileSync(activeConfigPath, 'utf8')
                : DEFAULT_CONFIG_YAML;

            const parsedDoc = YAML.parse(seedRaw);
            const rawObj: Record<string, unknown> =
              typeof parsedDoc === 'object' && parsedDoc !== null && !Array.isArray(parsedDoc)
                ? { ...(parsedDoc as Record<string, unknown>) }
                : { version: 1 };

            if (rawObj.version === undefined) {
              rawObj.version = 1;
            }

            if (body.mode !== undefined) {
              if (body.mode !== 'enforce' && body.mode !== 'audit') {
                sendJson(res, 400, { error: 'Invalid mode. Expected "enforce" or "audit".' });
                return;
              }
              rawObj.mode = body.mode;
            }

            if (Array.isArray(body.presets)) {
              const cleaned = body.presets.filter(
                (p): p is string => typeof p === 'string' && VALID_PRESETS.has(p),
              );
              rawObj.presets = Array.from(new Set(cleaned));
            } else if (typeof body.togglePreset === 'string') {
              if (!VALID_PRESETS.has(body.togglePreset)) {
                sendJson(res, 400, { error: `Unknown preset "${body.togglePreset}".` });
                return;
              }
              const currentPresets = Array.isArray(rawObj.presets)
                ? rawObj.presets.filter((p): p is string => typeof p === 'string')
                : [...currentConfig.presets];
              const set = new Set(currentPresets);
              if (set.has(body.togglePreset)) {
                set.delete(body.togglePreset);
              } else {
                set.add(body.togglePreset);
              }
              rawObj.presets = Array.from(set);
            }

            if (
              typeof body.features === 'object' &&
              body.features !== null &&
              !Array.isArray(body.features)
            ) {
              for (const [key, val] of Object.entries(body.features as Record<string, unknown>)) {
                if (!PATCHABLE_FEATURES.has(key) || typeof val !== 'boolean') {
                  continue;
                }
                const existingSection = rawObj[key];
                const nextSection =
                  typeof existingSection === 'object' &&
                  existingSection !== null &&
                  !Array.isArray(existingSection)
                    ? { ...(existingSection as Record<string, unknown>), enabled: val }
                    : { enabled: val };
                rawObj[key] = nextSection;
              }
            }

            const nextYaml = YAML.stringify(rawObj);
            let parsed: HookGuardConfig;
            try {
              parsed = parseConfigYaml(nextYaml, path.dirname(targetPath), targetPath);
            } catch (err) {
              const message = err instanceof Error ? err.message : 'Invalid YAML configuration';
              sendJson(res, 400, { error: message });
              return;
            }

            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, nextYaml, 'utf8');

            sendJson(res, 200, {
              ok: true,
              configPath: displayPath(targetPath),
              mtimeMs: getFileMtimeMs(targetPath),
              rawYaml: nextYaml,
              parsed,
            });
            return;
          }

          if (pathname === '/api/doctor' && req.method === 'GET') {
            const report = await runDoctorDiagnostics({
              cwd: options.cwd,
              configPath: options.configPath,
              dbPath: options.dbPath,
            });
            sendJson(res, 200, {
              ...report,
              cwd: displayPath(report.cwd),
              checks: report.checks.map((c) => ({
                ...c,
                detail: redactHomeInText(c.detail).replace(/\\/g, '/'),
              })),
              dbPath: displayPath(resolvedDbPath),
              dbSizeBytes: getSqliteTotalBytes(resolvedDbPath),
            });
            return;
          }

          if (pathname === '/api/prune' && req.method === 'POST') {
            const body = await readJsonBody(req);
            const rawDays = body.days !== undefined ? Number(body.days) : 30;
            if (!Number.isFinite(rawDays) || rawDays < 1 || rawDays > 3650) {
              sendJson(res, 400, { error: 'Field "days" must be between 1 and 3650.' });
              return;
            }
            const days = Math.trunc(rawDays);
            const olderThanMs = Date.now() - days * 86_400_000;
            const pruned = repo.pruneOldRecords(olderThanMs);
            sendJson(res, 200, {
              ok: true,
              days,
              ...pruned,
              dbSizeBytes: getSqliteTotalBytes(resolvedDbPath),
            });
            return;
          }

          sendJson(res, 404, { error: 'API route not found' });
          return;
        } finally {
          db.close();
        }
      }

      // Serve static dashboard bundle from dist/ui
      const safeRelPath = path
        .normalize(pathname === '/' ? '/index.html' : pathname)
        .replace(/^(\.\.(\/|\\|$))+/, '');
      let filePath = path.join(uiDir, safeRelPath);

      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(uiDir, 'index.html');
      }

      if (!fs.existsSync(filePath)) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('HookGuard UI bundle not found. Run "pnpm run build:ui" first.');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
      });
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Internal server error';
      sendJson(res, 500, { error: message });
    }
  });

  return server;
}

export async function startDashboardServer(options: DashboardServerOptions): Promise<http.Server> {
  const server = createDashboardServer(options);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const url = `http://${options.host}:${options.port}`;
  process.stdout.write(`HookGuard Dashboard running at ${url}\n`);
  process.stdout.write('Press Ctrl+C to stop.\n');

  return server;
}

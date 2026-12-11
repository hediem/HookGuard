import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { DEFAULT_CONFIG_YAML, getDefaultConfig } from '../config/defaults.js';
import {
  findConfigFile,
  loadConfig,
  parseConfigYaml,
  resolveWritableConfigPath,
} from '../config/loader.js';
import { HookGuardConfigSchema, type RuleConfig } from '../config/schema.js';
import { openDatabase, resolveDatabasePath } from '../storage/db.js';
import {
  HookGuardRepository,
  type AlertRecord,
  type SessionRecord,
  type ToolEventRecord,
} from '../storage/repository.js';
import { enrichSessionsWithAntigravityTitles } from '../utils/antigravity-titles.js';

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
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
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
  lines.push(`| Started | ${new Date(session.started_at).toISOString()} |`);
  lines.push(`| Last Updated | ${new Date(session.updated_at).toISOString()} |`);
  lines.push('');

  lines.push(`## Alerts (${alerts.length})`);
  if (alerts.length === 0) {
    lines.push('_No alerts recorded._');
  } else {
    for (const a of alerts) {
      lines.push(`- **[${a.severity.toUpperCase()}]** \`${a.type}\` (\`${a.rule_id ?? '-'}\`): ${a.message}`);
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
  const raw = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(raw) as Record<string, unknown>;
}

function displayPath(p: string): string {
  const home = os.homedir();
  if (p.toLowerCase().startsWith(home.toLowerCase())) {
    return `~${p.slice(home.length).replace(/\\/g, '/')}`;
  }
  return p;
}

function getFileMtimeMs(filePath: string | null): number {
  if (!filePath) return 0;
  try {
    return Math.trunc(fs.statSync(filePath).mtimeMs);
  } catch {
    return 0;
  }
}

function loadConfigSafe(cwd: string, explicitPath?: string) {
  const activePath = explicitPath ? path.resolve(explicitPath) : findConfigFile(cwd);
  const resolvedPath = activePath && fs.existsSync(activePath) ? activePath : null;
  const mtimeMs = getFileMtimeMs(resolvedPath);
  try {
    const { config, configPath } = loadConfig(cwd, explicitPath);
    return { config, configPath, mtimeMs: getFileMtimeMs(configPath), parseError: undefined };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid YAML configuration';
    return { config: getDefaultConfig(), configPath: resolvedPath, mtimeMs, parseError: message };
  }
}

export function createDashboardServer(options: DashboardServerOptions): http.Server {
  const uiDir = resolveUiDistDir();

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${options.host}:${options.port}`);
      const pathname = url.pathname;

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        });
        res.end();
        return;
      }

      if (pathname === '/api/stream' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });

        const buildSnapshot = () => {
          const streamDb = openDatabase(options.dbPath);
          try {
            const streamRepo = new HookGuardRepository(streamDb);
            const { config, configPath, mtimeMs: configMtimeMs } = loadConfigSafe(
              options.cwd,
              options.configPath,
            );
            const overview = streamRepo.getOverviewStats();
            const sessions = enrichSessionsWithAntigravityTitles(streamRepo.listSessions(50));
            const projects = streamRepo.listProjectRollups(20);
            const alerts = streamRepo.listAlerts({ limit: 100 });
            const blockedEvents = streamRepo.listToolEvents({ decision: 'block', limit: 30 });
            const signature = [
              overview.totalCalls,
              overview.blockedCalls,
              overview.warnedCalls,
              overview.loopAlerts,
              alerts[0]?.id ?? 0,
              sessions[0]?.updated_at ?? 0,
              sessions[0]?.extra_calls ?? 0,
              sessions[0]?.budget_limit_usd ?? 0,
              configPath ?? 'default',
              configMtimeMs,
              config.mode,
              config.budget.session_limit_usd,
              config.rules.length,
            ].join(':');
            return {
              signature,
              payload: {
                overview: {
                  overview,
                  mode: config.mode,
                  configPath: configPath ? displayPath(configPath) : null,
                  configMtimeMs,
                  dbPath: displayPath(resolveDatabasePath(options.dbPath)),
                  budgetLimitUsd: config.budget.session_limit_usd,
                },
                sessions,
                projects,
                alerts,
                blockedEvents,
              },
            };
          } finally {
            streamDb.close();
          }
        };

        let lastSignature = '';
        try {
          const initial = buildSnapshot();
          lastSignature = initial.signature;
          res.write(`event: snapshot\ndata: ${JSON.stringify(initial.payload)}\n\n`);
        } catch {
          res.write(`event: error\ndata: ${JSON.stringify({ error: 'Failed to load snapshot' })}\n\n`);
        }

        const pollTimer = setInterval(() => {
          if (res.writableEnded) return;
          try {
            const next = buildSnapshot();
            if (next.signature !== lastSignature) {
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
        const db = openDatabase(options.dbPath);
        try {
          const repo = new HookGuardRepository(db);

          if (pathname === '/api/overview' && req.method === 'GET') {
            const { config, configPath, mtimeMs: configMtimeMs } = loadConfigSafe(
              options.cwd,
              options.configPath,
            );
            sendJson(res, 200, {
              overview: repo.getOverviewStats(),
              mode: config.mode,
              configPath: configPath ? displayPath(configPath) : null,
              configMtimeMs,
              dbPath: displayPath(resolveDatabasePath(options.dbPath)),
              budgetLimitUsd: config.budget.session_limit_usd,
            });
            return;
          }

          if (pathname === '/api/sessions' && req.method === 'GET') {
            const limit = Number(url.searchParams.get('limit') ?? '50');
            sendJson(res, 200, {
              sessions: enrichSessionsWithAntigravityTitles(repo.listSessions(limit)),
            });
            return;
          }

          if (pathname === '/api/projects' && req.method === 'GET') {
            const limit = Number(url.searchParams.get('limit') ?? '20');
            sendJson(res, 200, { projects: repo.listProjectRollups(limit) });
            return;
          }

          const extendMatch = /^\/api\/sessions\/([^/]+)\/extend$/.exec(pathname);
          if (extendMatch && req.method === 'POST') {
            const sessionId = decodeURIComponent(extendMatch[1]);
            const body = await readJsonBody(req);
            const addCalls = typeof body.addCalls === 'number' ? Math.max(0, Math.trunc(body.addCalls)) : 0;
            const addBudgetUsd = typeof body.addBudgetUsd === 'number' ? Math.max(0, Number(body.addBudgetUsd)) : 0;

            if (addCalls === 0 && addBudgetUsd === 0) {
              sendJson(res, 400, { error: 'Specify positive addCalls and/or addBudgetUsd.' });
              return;
            }

            const updated = repo.extendSession({ sessionId, addCalls, addBudgetUsd });
            if (!updated) {
              sendJson(res, 404, { error: `Session "${sessionId}" not found.` });
              return;
            }
            sendJson(res, 200, { ok: true, session: updated });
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
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'no-store',
              });
              res.end(payload);
              return;
            }

            const md = formatSessionAuditMarkdown(session, events, alerts);
            res.writeHead(200, {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Content-Disposition': `attachment; filename="hookguard-session-${safeFilename}.md"`,
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-store',
            });
            res.end(md);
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

          if (pathname === '/api/rules/from-event' && req.method === 'POST') {
            const body = await readJsonBody(req);
            let newRule: RuleConfig;
            try {
              newRule = buildRuleFromEvent(body);
            } catch (err) {
              sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid rule payload' });
              return;
            }

            const targetPath = resolveWritableConfigPath(options.cwd, options.configPath);
            const existingRaw = fs.existsSync(targetPath)
              ? fs.readFileSync(targetPath, 'utf8')
              : DEFAULT_CONFIG_YAML;

            const rawObj = (YAML.parse(existingRaw) as Record<string, unknown>) ?? { version: 1 };
            const existingRules = Array.isArray(rawObj.rules) ? [...rawObj.rules] : [];
            const filtered = existingRules.filter(
              (r) => !(typeof r === 'object' && r !== null && (r as { id?: string }).id === newRule.id),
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

          if (pathname === '/api/events' && req.method === 'GET') {
            const sessionId = url.searchParams.get('sessionId') ?? undefined;
            const decision = url.searchParams.get('decision') ?? undefined;
            const limit = Number(url.searchParams.get('limit') ?? '100');
            sendJson(res, 200, { events: repo.listToolEvents({ sessionId, decision, limit }) });
            return;
          }

          if (pathname === '/api/alerts' && req.method === 'GET') {
            const sessionId = url.searchParams.get('sessionId') ?? undefined;
            const type = url.searchParams.get('type') ?? undefined;
            const limit = Number(url.searchParams.get('limit') ?? '100');
            sendJson(res, 200, { alerts: repo.listAlerts({ sessionId, type, limit }) });
            return;
          }

          if (pathname === '/api/config' && req.method === 'GET') {
            const { config, configPath, mtimeMs, parseError } = loadConfigSafe(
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

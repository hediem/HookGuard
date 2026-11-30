import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG_YAML } from '../config/defaults.js';
import { loadConfig, parseConfigYaml } from '../config/loader.js';
import { openDatabase, resolveDatabasePath } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';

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
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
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

export function createDashboardServer(options: DashboardServerOptions): http.Server {
  const uiDir = resolveUiDistDir();

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${options.host}:${options.port}`);
      const pathname = url.pathname;

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        });
        res.end();
        return;
      }

      if (pathname.startsWith('/api/')) {
        const db = openDatabase(options.dbPath);
        try {
          const repo = new HookGuardRepository(db);

          if (pathname === '/api/overview' && req.method === 'GET') {
            const { config, configPath } = loadConfig(options.cwd, options.configPath);
            sendJson(res, 200, {
              overview: repo.getOverviewStats(),
              mode: config.mode,
              configPath: configPath ? displayPath(configPath) : null,
              dbPath: displayPath(resolveDatabasePath(options.dbPath)),
              budgetLimitUsd: config.budget.session_limit_usd,
            });
            return;
          }

          if (pathname === '/api/sessions' && req.method === 'GET') {
            const limit = Number(url.searchParams.get('limit') ?? '50');
            sendJson(res, 200, { sessions: repo.listSessions(limit) });
            return;
          }

          if (pathname === '/api/projects' && req.method === 'GET') {
            const limit = Number(url.searchParams.get('limit') ?? '20');
            sendJson(res, 200, { projects: repo.listProjectRollups(limit) });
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
            const { config, configPath } = loadConfig(options.cwd, options.configPath);
            const rawYaml =
              configPath && fs.existsSync(configPath)
                ? fs.readFileSync(configPath, 'utf8')
                : DEFAULT_CONFIG_YAML;
            sendJson(res, 200, {
              configPath: displayPath(configPath ?? path.join(options.cwd, 'hookguard.yaml')),
              exists: Boolean(configPath),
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

            let parsed;
            try {
              parsed = parseConfigYaml(body.rawYaml);
            } catch (err) {
              const message = err instanceof Error ? err.message : 'Invalid YAML configuration';
              sendJson(res, 400, { error: message });
              return;
            }

            const { configPath } = loadConfig(options.cwd, options.configPath);
            const targetPath = configPath ?? path.join(options.cwd, 'hookguard.yaml');
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, body.rawYaml, 'utf8');

            sendJson(res, 200, {
              ok: true,
              configPath: targetPath,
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

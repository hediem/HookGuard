import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDashboardServer } from '../src/server/app.js';

const MUTATING_HEADERS = {
  'Content-Type': 'application/json',
  'X-HookGuard-Request': '1',
};

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-srv-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Dashboard HTTP Server', () => {
  it('serves overview, config read/write with Zod validation, and static UI bundle', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    const server = createDashboardServer({
      host: '127.0.0.1',
      port: 0,
      cwd: dir,
      dbPath,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const ovRes = await fetch(`${base}/api/overview`);
      expect(ovRes.status).toBe(200);
      expect(ovRes.headers.get('access-control-allow-origin')).toBeNull();
      const ov = (await ovRes.json()) as { mode: string; overview: { totalCalls: number } };
      expect(ov.mode).toBe('enforce');
      expect(ov.overview.totalCalls).toBe(0);

      // Invalid config should be rejected with 400
      const badRes = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: MUTATING_HEADERS,
        body: JSON.stringify({ rawYaml: 'version: 999\nmode: invalid_mode\n' }),
      });
      expect(badRes.status).toBe(400);

      // Valid config should save to hookguard.yaml
      const goodRes = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: MUTATING_HEADERS,
        body: JSON.stringify({ rawYaml: 'version: 1\nmode: audit\n' }),
      });
      expect(goodRes.status).toBe(200);
      expect(fs.existsSync(path.join(dir, 'hookguard.yaml'))).toBe(true);

      // Static UI index.html should be served
      const htmlRes = await fetch(`${base}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('HookGuard');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('never overwrites global HOOKGUARD_HOME/hookguard.yaml when saving project config or rules', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    // Seed a global config file in the isolated HOOKGUARD_HOME directory
    const globalHome = process.env.HOOKGUARD_HOME!;
    const globalConfigPath = path.join(globalHome, 'hookguard.yaml');
    const globalSentinelYaml = 'version: 1\nmode: enforce\n# global-sentinel-do-not-mutate\n';
    fs.mkdirSync(globalHome, { recursive: true });
    fs.writeFileSync(globalConfigPath, globalSentinelYaml, 'utf8');

    const server = createDashboardServer({
      host: '127.0.0.1',
      port: 0,
      cwd: dir,
      dbPath,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // POST /api/rules/from-event writes to <dir>/hookguard.yaml, NOT globalConfigPath
      const ruleRes = await fetch(`${base}/api/rules/from-event`, {
        method: 'POST',
        headers: MUTATING_HEADERS,
        body: JSON.stringify({ actionType: 'shell', target: 'docker system prune -af' }),
      });
      expect(ruleRes.status).toBe(200);
      expect(fs.existsSync(path.join(dir, 'hookguard.yaml'))).toBe(true);
      expect(fs.readFileSync(globalConfigPath, 'utf8')).toBe(globalSentinelYaml);

      // PUT /api/config also writes to <dir>/hookguard.yaml, leaving globalConfigPath untouched
      fs.rmSync(path.join(dir, 'hookguard.yaml'), { force: true });
      const putRes = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: MUTATING_HEADERS,
        body: JSON.stringify({ rawYaml: 'version: 1\nmode: audit\n' }),
      });
      expect(putRes.status).toBe(200);
      expect(fs.existsSync(path.join(dir, 'hookguard.yaml'))).toBe(true);
      expect(fs.readFileSync(path.join(dir, 'hookguard.yaml'), 'utf8')).toContain('mode: audit');
      expect(fs.readFileSync(globalConfigPath, 'utf8')).toBe(globalSentinelYaml);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects foreign Origin headers, DNS-rebinding Host headers, and CSRF simple POSTs without X-HookGuard-Request with 403', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    const server = createDashboardServer({
      host: '127.0.0.1',
      port: 0,
      cwd: dir,
      dbPath,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    const rawHttpRequest = (
      reqPath: string,
      method: string,
      headers: Record<string, string>,
      body?: string,
    ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path: reqPath,
            method,
            headers,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on('end', () => {
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
              });
            });
          },
        );
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
      });

    try {
      // 1. Foreign Origin on GET /api/overview -> 403
      const foreignGet = await fetch(`${base}/api/overview`, {
        headers: { Origin: 'https://evil.example' },
      });
      expect(foreignGet.status).toBe(403);
      expect(foreignGet.headers.get('access-control-allow-origin')).toBeNull();

      // 2. Origin: null (sandboxed iframe / data: URI) -> 403
      const nullOrigin = await fetch(`${base}/api/config`, {
        headers: { Origin: 'null' },
      });
      expect(nullOrigin.status).toBe(403);

      // 3. Cross-port Origin on localhost (e.g. compromised app on localhost:3000) -> 403
      const wrongPortOrigin = await fetch(`${base}/api/overview`, {
        headers: { Origin: 'http://127.0.0.1:3000' },
      });
      expect(wrongPortOrigin.status).toBe(403);

      // 4. Foreign Origin on OPTIONS preflight -> 403 and no wildcard CORS header
      const preflightForeign = await fetch(`${base}/api/config/patch`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://attacker.tld' },
      });
      expect(preflightForeign.status).toBe(403);
      expect(preflightForeign.headers.get('access-control-allow-origin')).toBeNull();

      // 5. DNS-rebinding Host header -> 403
      const rebindGet = await rawHttpRequest('/api/overview', 'GET', {
        Host: `rebind.attacker.tld:${port}`,
      });
      expect(rebindGet.status).toBe(403);

      const rebindNoPort = await rawHttpRequest('/api/config', 'GET', {
        Host: '127.0.0.1.evil.com',
      });
      expect(rebindNoPort.status).toBe(403);

      // 6. Simple text/plain POST CSRF without X-HookGuard-Request -> 403
      const simpleCsrf = await fetch(`${base}/api/config/patch`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ mode: 'audit' }),
      });
      expect(simpleCsrf.status).toBe(403);
      expect(fs.existsSync(path.join(dir, 'hookguard.yaml'))).toBe(false);

      // 7. JSON POST without X-HookGuard-Request -> 403
      const missingCustomHeader = await fetch(`${base}/api/config/patch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'audit' }),
      });
      expect(missingCustomHeader.status).toBe(403);

      // 8. POST with X-HookGuard-Request: 1 but text/plain Content-Type -> 403
      const wrongContentType = await fetch(`${base}/api/config/patch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
          'X-HookGuard-Request': '1',
        },
        body: JSON.stringify({ mode: 'audit' }),
      });
      expect(wrongContentType.status).toBe(403);

      // 9. DELETE without X-HookGuard-Request -> 403
      const unauthDelete = await fetch(`${base}/api/sessions/non-existent`, {
        method: 'DELETE',
      });
      expect(unauthDelete.status).toBe(403);

      // 10. Legitimate same-origin browser mutation with Origin + X-HookGuard-Request + application/json succeeds
      const validMutation = await fetch(`${base}/api/config/patch`, {
        method: 'POST',
        headers: {
          Origin: `http://127.0.0.1:${port}`,
          'Content-Type': 'application/json',
          'X-HookGuard-Request': '1',
        },
        body: JSON.stringify({ mode: 'audit' }),
      });
      expect(validMutation.status).toBe(200);
      expect(validMutation.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDashboardServer } from '../src/server/app.js';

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
      const ov = (await ovRes.json()) as { mode: string; overview: { totalCalls: number } };
      expect(ov.mode).toBe('enforce');
      expect(ov.overview.totalCalls).toBe(0);

      // Invalid config should be rejected with 400
      const badRes = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawYaml: 'version: 999\nmode: invalid_mode\n' }),
      });
      expect(badRes.status).toBe(400);

      // Valid config should save to hookguard.yaml
      const goodRes = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionType: 'shell', target: 'docker system prune -af' }),
      });
      expect(ruleRes.status).toBe(200);
      expect(fs.existsSync(path.join(dir, 'hookguard.yaml'))).toBe(true);
      expect(fs.readFileSync(globalConfigPath, 'utf8')).toBe(globalSentinelYaml);

      // PUT /api/config also writes to <dir>/hookguard.yaml, leaving globalConfigPath untouched
      fs.rmSync(path.join(dir, 'hookguard.yaml'), { force: true });
      const putRes = await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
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
});

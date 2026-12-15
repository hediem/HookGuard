import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfigYaml } from '../src/config/yaml-parser.js';
import { computeTargetHash } from '../src/engine/loop-detector.js';
import { createDashboardServer } from '../src/server/app.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-dashv2-'));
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

describe('Dashboard v2 (SSE stream, One-Click Block Rule, Session Audit Export)', () => {
  it('streams initial SSE snapshot, creates block rules from events, and exports Markdown & JSON audits', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    // Seed one session + event
    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      repo.recordPreToolEvent(
        {
          agent: 'claude-code',
          phase: 'pre',
          sessionId: 'audit-sess-1',
          toolCallId: 'call-1',
          toolName: 'Bash',
          actionType: 'shell',
          target: 'npm publish --access public',
          cwd: dir,
          rawInputChars: 30,
          rawOutputChars: 0,
          isError: false,
          timestamp: Date.now(),
        },
        {
          decision: 'allow',
          alerts: [],
          estimatedInputTokens: 1500,
          estimatedCachedTokens: 0,
          estimatedOutputTokens: 20,
          estimatedCostUsd: 0.0048,
        },
        computeTargetHash('shell', 'npm publish --access public'),
        5.0,
        7,
      );
    } finally {
      db.close();
    }

    const server = createDashboardServer({
      host: '127.0.0.1',
      port: 0,
      cwd: dir,
      dbPath,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. SSE /api/stream emits an initial snapshot event
      const controller = new AbortController();
      const sseRes = await fetch(`${base}/api/stream`, { signal: controller.signal });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

      const reader = sseRes.body!.getReader();
      const firstChunk = await reader.read();
      const text = new TextDecoder().decode(firstChunk.value);
      expect(text).toContain('event: snapshot');
      expect(text).toContain('audit-sess-1');
      controller.abort();

      // 2. One-click POST /api/rules/from-event creates and persists a valid rule in hookguard.yaml
      const ruleRes = await fetch(`${base}/api/rules/from-event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
        body: JSON.stringify({
          actionType: 'shell',
          target: 'npm publish --access public',
        }),
      });
      expect(ruleRes.status).toBe(200);
      const ruleData = (await ruleRes.json()) as { ok: boolean; rule: { id: string; action: string } };
      expect(ruleData.ok).toBe(true);
      expect(ruleData.rule.action).toBe('block');

      const savedYaml = fs.readFileSync(path.join(dir, 'hookguard.yaml'), 'utf8');
      const parsedCfg = parseConfigYaml(savedYaml);
      expect(parsedCfg.rules.some((r) => r.id === ruleData.rule.id)).toBe(true);

      // 3. Export Markdown audit report
      const mdRes = await fetch(`${base}/api/sessions/audit-sess-1/export?format=md`);
      expect(mdRes.status).toBe(200);
      expect(mdRes.headers.get('content-type')).toContain('text/markdown');
      const mdText = await mdRes.text();
      expect(mdText).toContain('# HookGuard Session Audit Report: `audit-sess-1`');
      expect(mdText).toContain('npm publish --access public');

      // 4. Export JSON audit report
      const jsonRes = await fetch(`${base}/api/sessions/audit-sess-1/export?format=json`);
      expect(jsonRes.status).toBe(200);
      const jsonReport = (await jsonRes.json()) as {
        session: { id: string };
        events: Array<{ target: string }>;
      };
      expect(jsonReport.session.id).toBe('audit-sess-1');
      expect(jsonReport.events).toHaveLength(1);

      // 5. Missing session returns 404
      const missingRes = await fetch(`${base}/api/sessions/does-not-exist/export?format=md`);
      expect(missingRes.status).toBe(404);

      // 6. External edits to hookguard.yaml on disk push an SSE `event: update` automatically
      const syncController = new AbortController();
      const syncSseRes = await fetch(`${base}/api/stream`, { signal: syncController.signal });
      const syncReader = syncSseRes.body!.getReader();
      const initialFrame = new TextDecoder().decode((await syncReader.read()).value);
      expect(initialFrame).toContain('event: snapshot');
      expect(initialFrame).toContain('"mode":"enforce"');

      // Modify hookguard.yaml directly on disk (outside the dashboard API) with a distinct mtime
      const cfgFile = path.join(dir, 'hookguard.yaml');
      fs.writeFileSync(
        cfgFile,
        'version: 1\nmode: audit\nbudget:\n  session_limit_usd: 19.5\n',
        'utf8',
      );
      const futureTime = new Date(Date.now() + 5000);
      fs.utimesSync(cfgFile, futureTime, futureTime);

      const updateChunk = await syncReader.read();
      const updateFrame = new TextDecoder().decode(updateChunk.value);
      syncController.abort();

      expect(updateFrame).toContain('event: update');
      expect(updateFrame).toContain('"mode":"audit"');
      expect(updateFrame).toContain('"budgetLimitUsd":19.5');

      const cfgApiRes = await fetch(`${base}/api/config`);
      const cfgApiData = (await cfgApiRes.json()) as { mtimeMs: number; rawYaml: string };
      expect(cfgApiData.mtimeMs).toBeGreaterThan(0);
      expect(cfgApiData.rawYaml).toContain('session_limit_usd: 19.5');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { computeTargetHash } from '../src/engine/loop-detector.js';
import { createDashboardServer } from '../src/server/app.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

const tempDirs: string[] = [];
const prevAgEnv = process.env.HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB;

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-dashv3-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  if (prevAgEnv === undefined) {
    delete process.env.HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB;
  } else {
    process.env.HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB = prevAgEnv;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Dashboard v3 (Server-Side Pagination & Actionable Control Center APIs)', () => {
  it('paginates sessions, alerts, events, projects, and searches official Antigravity titles', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');
    const agDbPath = path.join(dir, 'conversation_summaries.db');

    // Create mock Antigravity conversation_summaries.db
    const agDb = new DatabaseSync(agDbPath);
    try {
      agDb.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          title TEXT,
          parent_conversation_id TEXT
        );
      `);
      agDb
        .prepare(
          'INSERT INTO conversation_summaries (conversation_id, title, parent_conversation_id) VALUES (?, ?, NULL)',
        )
        .run('ag-conv-special', 'Official Sidebar Release Audit');
    } finally {
      agDb.close();
    }
    process.env.HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB = agDbPath;

    // Seed 7 sessions across 2 projects (Windows backslash + POSIX slash paths), 12 events, and 6 alerts
    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const baseTime = Date.now() - 100_000;

      for (let i = 1; i <= 6; i++) {
        const isAlpha = i % 2 === 1;
        const workspace = isAlpha
          ? `C:\\Users\\dev\\repos\\ProjectAlpha`
          : `/home/dev/repos/ProjectAlpha-Extra`;
        const sid = `sess-${i}`;

        for (let callIdx = 1; callIdx <= 2; callIdx++) {
          const isBlock = callIdx === 2;
          const target = isBlock ? `git push --force origin branch-${i}` : `npm test -- --run ${i}`;
          repo.recordPreToolEvent(
            {
              agent: isAlpha ? 'claude-code' : 'cursor',
              phase: 'pre',
              sessionId: sid,
              sessionTitle: `Session Task ${i}`,
              toolCallId: `call-${i}-${callIdx}`,
              toolName: 'Bash',
              actionType: 'shell',
              target,
              cwd: workspace,
              rawInputChars: target.length,
              rawOutputChars: 0,
              isError: false,
              timestamp: baseTime + i * 1000 + callIdx * 10,
            },
            {
              decision: isBlock ? 'block' : 'allow',
              matchedRuleId: isBlock ? 'block-force-push' : undefined,
              reason: isBlock ? 'Force push blocked' : undefined,
              alerts: isBlock
                ? [
                    {
                      type: i <= 4 ? 'security_block' : 'turn_limit_exceeded',
                      severity: 'critical',
                      ruleId: i <= 4 ? 'block-force-push' : 'max-calls-per-session',
                      title: 'Blocked command',
                      message: `Alert message #${i}`,
                    },
                  ]
                : [],
              estimatedInputTokens: 500,
              estimatedCachedTokens: 200,
              estimatedOutputTokens: 40,
              estimatedCostUsd: 0.01,
            },
            computeTargetHash('shell', target),
            5.0,
            4,
          );
        }
      }

      // 7th session: Antigravity session whose SQLite title is empty, official title is in agDbPath
      repo.recordPreToolEvent(
        {
          agent: 'antigravity',
          phase: 'pre',
          sessionId: 'ag-conv-special',
          toolCallId: 'ag-call-1',
          toolName: 'run_command',
          actionType: 'shell',
          target: 'pnpm run build',
          cwd: `C:\\Users\\dev\\repos\\HookGuard`,
          rawInputChars: 14,
          rawOutputChars: 0,
          isError: false,
          timestamp: baseTime + 50_000,
        },
        {
          decision: 'allow',
          alerts: [],
          estimatedInputTokens: 600,
          estimatedCachedTokens: 0,
          estimatedOutputTokens: 20,
          estimatedCostUsd: 0.005,
        },
        computeTargetHash('shell', 'pnpm run build'),
        5.0,
        3,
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

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Paginated /api/sessions (page 1 & page 2)
      const p1Res = await fetch(`${base}/api/sessions?limit=3&offset=0`);
      expect(p1Res.status).toBe(200);
      const p1 = (await p1Res.json()) as {
        sessions: Array<{ id: string; title: string | null }>;
        total: number;
        limit: number;
        offset: number;
        distinctProjects: string[];
        distinctAgents: string[];
      };
      expect(p1.total).toBe(7);
      expect(p1.limit).toBe(3);
      expect(p1.offset).toBe(0);
      expect(p1.sessions).toHaveLength(3);
      // Most recent session is ag-conv-special with official sidebar title
      expect(p1.sessions[0].id).toBe('ag-conv-special');
      expect(p1.sessions[0].title).toBe('Official Sidebar Release Audit');
      expect(p1.distinctProjects).toEqual(['HookGuard', 'ProjectAlpha', 'ProjectAlpha-Extra']);
      expect(p1.distinctAgents).toEqual(['antigravity', 'claude-code', 'cursor']);

      const p3Res = await fetch(`${base}/api/sessions?limit=3&offset=6`);
      const p3 = (await p3Res.json()) as { sessions: Array<{ id: string }>; total: number };
      expect(p3.total).toBe(7);
      expect(p3.sessions).toHaveLength(1);
      expect(p3.sessions[0].id).toBe('sess-1');

      // 2. Exact Windows project basename filter (`ProjectAlpha` must NOT match `ProjectAlpha-Extra`)
      const projRes = await fetch(`${base}/api/sessions?project=ProjectAlpha&limit=10&offset=0`);
      const projPage = (await projRes.json()) as { sessions: Array<{ id: string }>; total: number };
      expect(projPage.total).toBe(3);
      expect(projPage.sessions.map((s) => s.id)).toEqual(['sess-5', 'sess-3', 'sess-1']);

      // 3. Server-side search matches official Antigravity title from conversation_summaries.db
      const agSearchRes = await fetch(
        `${base}/api/sessions?search=${encodeURIComponent('Sidebar Release')}&limit=10&offset=0`,
      );
      const agSearch = (await agSearchRes.json()) as {
        sessions: Array<{ id: string; title: string }>;
        total: number;
      };
      expect(agSearch.total).toBe(1);
      expect(agSearch.sessions[0].id).toBe('ag-conv-special');

      // 4. Paginated /api/alerts with dynamic typeCounts and enriched event_target
      const alertsRes = await fetch(`${base}/api/alerts?limit=2&offset=0`);
      const alertsPage = (await alertsRes.json()) as {
        alerts: Array<{
          id: number;
          type: string;
          session_title: string;
          event_target: string;
        }>;
        total: number;
        typeCounts: Record<string, number>;
      };
      expect(alertsPage.total).toBe(6);
      expect(alertsPage.alerts).toHaveLength(2);
      expect(alertsPage.typeCounts).toEqual({
        security_block: 4,
        turn_limit_exceeded: 2,
      });
      expect(alertsPage.alerts[0].event_target).toContain('git push --force');

      const filteredAlertsRes = await fetch(
        `${base}/api/alerts?type=turn_limit_exceeded&limit=10&offset=0`,
      );
      const filteredAlerts = (await filteredAlertsRes.json()) as {
        alerts: Array<{ type: string }>;
        total: number;
        typeCounts: Record<string, number>;
      };
      expect(filteredAlerts.total).toBe(2);
      expect(filteredAlerts.alerts).toHaveLength(2);
      // typeCounts preserves counts across all non-type-filtered alerts so UI filter chips stay visible
      expect(filteredAlerts.typeCounts.security_block).toBe(4);

      // 5. Paginated /api/events for a session
      const evPageRes = await fetch(`${base}/api/events?sessionId=sess-1&limit=1&offset=0`);
      const evPage = (await evPageRes.json()) as {
        events: Array<{ target: string }>;
        total: number;
      };
      expect(evPage.total).toBe(2);
      expect(evPage.events).toHaveLength(1);

      // 6. Paginated /api/projects
      const prPageRes = await fetch(`${base}/api/projects?limit=2&offset=0`);
      const prPage = (await prPageRes.json()) as {
        projects: Array<{ projectId: string }>;
        total: number;
      };
      expect(prPage.total).toBe(3);
      expect(prPage.projects).toHaveLength(2);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('supports allow-once revoke, session delete, config/patch, rules/test sandbox & paginated replay, doctor, and prune', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      for (let i = 1; i <= 4; i++) {
        const target = `docker deploy service-${i}`;
        repo.recordPreToolEvent(
          {
            agent: 'claude-code',
            phase: 'pre',
            sessionId: 'replay-sess',
            toolCallId: `c-${i}`,
            toolName: 'Bash',
            actionType: 'shell',
            target,
            cwd: dir,
            rawInputChars: target.length,
            rawOutputChars: 0,
            isError: false,
            timestamp: Date.now() - 40 * 86_400_000 + i * 1000, // 40 days old
          },
          {
            decision: 'allow',
            alerts: [],
            estimatedInputTokens: 200,
            estimatedCachedTokens: 0,
            estimatedOutputTokens: 10,
            estimatedCostUsd: 0.001,
          },
          computeTargetHash('shell', target),
          5.0,
          2,
        );
      }

      repo.recordPreToolEvent(
        {
          agent: 'claude-code',
          phase: 'pre',
          sessionId: 'temp-delete-sess',
          toolCallId: 'del-1',
          toolName: 'Bash',
          actionType: 'shell',
          target: 'echo hello',
          cwd: dir,
          rawInputChars: 10,
          rawOutputChars: 0,
          isError: false,
          timestamp: Date.now(),
        },
        {
          decision: 'allow',
          alerts: [],
          estimatedInputTokens: 100,
          estimatedCachedTokens: 0,
          estimatedOutputTokens: 10,
          estimatedCostUsd: 0.0005,
        },
        computeTargetHash('shell', 'echo hello'),
        5.0,
        1,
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

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Grant and revoke allow-once lease
      const grantRes = await fetch(`${base}/api/allow-once`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
        body: JSON.stringify({ actionType: 'shell', target: 'git push --force', ttlSeconds: 300 }),
      });
      expect(grantRes.status).toBe(200);
      const { grant } = (await grantRes.json()) as { grant: { id: number } };

      const listBefore = (await (await fetch(`${base}/api/allow-once`)).json()) as {
        grants: Array<{ id: number }>;
      };
      expect(listBefore.grants).toHaveLength(1);

      const revokeRes = await fetch(`${base}/api/allow-once/${grant.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
      });
      expect(revokeRes.status).toBe(200);

      const listAfter = (await (await fetch(`${base}/api/allow-once`)).json()) as {
        grants: Array<{ id: number }>;
      };
      expect(listAfter.grants).toHaveLength(0);

      // 2. Quick config patch (mode, togglePreset, features) writes to workspace hookguard.yaml
      const patchRes = await fetch(`${base}/api/config/patch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
        body: JSON.stringify({
          mode: 'audit',
          togglePreset: 'database-safe',
          features: { workspace_jail: true },
        }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        ok: boolean;
        parsed: {
          mode: string;
          presets: string[];
          workspace_jail: { enabled: boolean };
        };
      };
      expect(patched.ok).toBe(true);
      expect(patched.parsed.mode).toBe('audit');
      expect(patched.parsed.presets).toContain('database-safe');
      expect(patched.parsed.workspace_jail.enabled).toBe(true);

      // 3. Dry-run rule test against unsaved draftYaml
      const draftYaml = [
        'version: 1',
        'mode: enforce',
        'presets: [recommended]',
        'rules:',
        '  - id: block-docker-deploy',
        '    target: command',
        '    match:',
        '      prefix: "docker deploy"',
        '    action: block',
        '    message: "Manual deploy blocked"',
      ].join('\n');

      const singleTestRes = await fetch(`${base}/api/rules/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
        body: JSON.stringify({
          actionType: 'shell',
          target: 'docker deploy service-1',
          draftYaml,
        }),
      });
      expect(singleTestRes.status).toBe(200);
      const singleTest = (await singleTestRes.json()) as {
        decision: string;
        matchedRuleId: string;
      };
      expect(singleTest.decision).toBe('block');
      expect(singleTest.matchedRuleId).toBe('block-docker-deploy');

      // 4. Paginated history replay against draftYaml (4 recorded events flip from allow -> block)
      const replayRes = await fetch(`${base}/api/rules/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
        body: JSON.stringify({
          replay: true,
          sessionId: 'replay-sess',
          limit: 2,
          offset: 0,
          draftYaml,
        }),
      });
      expect(replayRes.status).toBe(200);
      const replayData = (await replayRes.json()) as {
        totalReplayed: number;
        changedCount: number;
        newlyBlocked: number;
        totalChanges: number;
        changes: Array<{ oldDecision: string; newDecision: string }>;
      };
      expect(replayData.totalReplayed).toBe(4);
      expect(replayData.changedCount).toBe(4);
      expect(replayData.newlyBlocked).toBe(4);
      expect(replayData.totalChanges).toBe(4);
      expect(replayData.changes).toHaveLength(2);
      expect(replayData.changes[0].newDecision).toBe('block');

      // 5. GET /api/sessions/:id & DELETE /api/sessions/:id
      const getSingle = await fetch(`${base}/api/sessions/temp-delete-sess`);
      expect(getSingle.status).toBe(200);

      const delRes = await fetch(`${base}/api/sessions/temp-delete-sess`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
      });
      expect(delRes.status).toBe(200);

      const getAfterDel = await fetch(`${base}/api/sessions/temp-delete-sess`);
      expect(getAfterDel.status).toBe(404);

      // 6. GET /api/doctor
      const docRes = await fetch(`${base}/api/doctor`);
      expect(docRes.status).toBe(200);
      const docData = (await docRes.json()) as {
        ok: boolean;
        dbSizeBytes: number;
        checks: Array<{ id: string }>;
      };
      expect(docData.dbSizeBytes).toBeGreaterThan(0);
      expect(docData.checks.some((c) => c.id === 'sqlite-health')).toBe(true);

      // 7. POST /api/prune removes 40-day-old replay-sess
      const pruneRes = await fetch(`${base}/api/prune`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
        body: JSON.stringify({ days: 30 }),
      });
      expect(pruneRes.status).toBe(200);
      const pruneData = (await pruneRes.json()) as {
        ok: boolean;
        deletedSessions: number;
        deletedEvents: number;
      };
      expect(pruneData.ok).toBe(true);
      expect(pruneData.deletedSessions).toBe(1);
      expect(pruneData.deletedEvents).toBe(4);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

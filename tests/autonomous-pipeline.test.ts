import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { getDefaultConfig, resolveEffectiveRules } from '../src/config/defaults.js';
import { parseConfigYaml } from '../src/config/loader.js';
import {
  BloatDetectionSchema,
  BudgetSchema,
  ConcurrencyGuardSchema,
  HookGuardConfigSchema,
} from '../src/config/schema.js';
import { evaluateBloatDetection } from '../src/engine/bloat-detector.js';
import { estimateEventCost, evaluateBudget, evaluateTurnBudget } from '../src/engine/budget.js';
import { evaluateConcurrencyGuard } from '../src/engine/concurrency.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';
import { computeTargetHash, type HistoricalToolEvent } from '../src/engine/loop-detector.js';
import { createDashboardServer } from '../src/server/app.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';
import { resolveProjectId } from '../src/utils/project.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(prefix = 'hookguard-auto-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeEvent(overrides: Partial<NormalizedHookEvent> = {}): NormalizedHookEvent {
  return {
    agent: 'antigravity',
    phase: 'pre',
    sessionId: 'lane-a',
    toolName: 'run_command',
    actionType: 'shell',
    target: 'pnpm test',
    cwd: '/repo',
    rawInputChars: 40,
    rawOutputChars: 0,
    isError: false,
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Autonomous Preset Rules & Backward Compatibility', () => {
  it('blocks git push, main merge, WIP discard, VRT snapshot writes, and docker prune when autonomous preset is enabled', () => {
    const config = HookGuardConfigSchema.parse({ presets: ['recommended', 'autonomous'] });

    const blockedCommands = [
      'git push origin feat/login',
      'git merge main',
      'git checkout master',
      'git switch main',
      'git clean -fd',
      'git checkout -- .',
      'git restore .',
      'docker system prune -af',
      'docker volume rm app_pgdata',
    ];

    for (const cmd of blockedCommands) {
      const res = evaluateHookEvent(makeEvent({ target: cmd }), config, {
        recentEvents: [],
        sessionSpentUsd: 0,
        sessionAlreadyWarned: false,
      });
      expect(res.decision, `Expected autonomous preset to block: ${cmd}`).toBe('block');
    }

    const blockedWrites = [
      'C:\\repo\\tests\\__snapshots__\\admin.png',
      '/repo/vrt-ref/dashboard.png',
      '/repo/src/Button.test.tsx.snap',
    ];

    for (const filePath of blockedWrites) {
      const res = evaluateHookEvent(
        makeEvent({ toolName: 'write_file', actionType: 'file_write', target: filePath }),
        config,
        { recentEvents: [], sessionSpentUsd: 0, sessionAlreadyWarned: false },
      );
      expect(res.decision, `Expected autonomous preset to block write: ${filePath}`).toBe('block');
    }
  });

  it('allows safe git/file operations and keeps default recommended preset backward compatible', () => {
    const autonomousConfig = HookGuardConfigSchema.parse({
      presets: ['recommended', 'autonomous'],
    });

    const allowedCommands = [
      'git status',
      'git checkout -b feat/new-domain',
      'git restore src/app.ts',
      'docker ps',
    ];

    for (const cmd of allowedCommands) {
      const res = evaluateHookEvent(makeEvent({ target: cmd }), autonomousConfig, {
        recentEvents: [],
        sessionSpentUsd: 0,
        sessionAlreadyWarned: false,
      });
      expect(res.decision, `Expected autonomous preset to allow: ${cmd}`).toBe('allow');
    }

    // Reading a VRT reference screenshot is allowed (only file_write is blocked)
    const vrtRead = evaluateHookEvent(
      makeEvent({ toolName: 'read_file', actionType: 'file_read', target: '/repo/vrt-ref/login.png' }),
      autonomousConfig,
      { recentEvents: [], sessionSpentUsd: 0, sessionAlreadyWarned: false },
    );
    expect(vrtRead.decision).toBe('allow');

    // Default recommended preset still allows regular git push (backward compatibility)
    const defaultCfg = getDefaultConfig();
    const normalPush = evaluateHookEvent(makeEvent({ target: 'git push origin feat/x' }), defaultCfg, {
      recentEvents: [],
      sessionSpentUsd: 0,
      sessionAlreadyWarned: false,
    });
    expect(normalPush.decision).toBe('allow');

    // User can disable a specific autonomous rule by reusing its ID
    const overridden = HookGuardConfigSchema.parse({
      presets: ['recommended', 'autonomous'],
      rules: [
        {
          id: 'autonomous-block-git-push',
          enabled: false,
          target: 'command',
          match: { prefix: 'git push' },
          action: 'block',
          message: 'disabled',
        },
      ],
    });
    expect(resolveEffectiveRules(overridden).some((r) => r.id === 'autonomous-block-git-push')).toBe(
      false,
    );
  });
});

describe('Turn Count Budget, Cache-Aware Cost & Safe Pause Guidance', () => {
  it('models growing cached_input tokens across turns when cached_context_growth_per_call > 0', () => {
    const cfg = BudgetSchema.parse({
      estimation: {
        cached_input_cost_per_1m: 0.1,
        cached_context_growth_per_call: 2000,
      },
    });

    const turn0 = estimateEventCost(makeEvent({ phase: 'pre' }), cfg, 0);
    const turn50 = estimateEventCost(makeEvent({ phase: 'pre' }), cfg, 50);
    const postEvent = estimateEventCost(makeEvent({ phase: 'post', rawOutputChars: 800 }), cfg, 50);

    expect(turn0.cachedInputTokens).toBe(0);
    expect(turn50.cachedInputTokens).toBe(100_000);
    expect(turn50.costUsd).toBeGreaterThan(turn0.costUsd);
    expect(postEvent.cachedInputTokens).toBe(0);
  });

  it('warns once at warn_calls_at_percent and blocks with Safe Pause guidance past max_calls_per_session', () => {
    const cfg = BudgetSchema.parse({
      max_calls_per_session: 10,
      warn_calls_at_percent: 80,
      safe_pause_guidance: true,
    });

    expect(evaluateTurnBudget(5, cfg, false).status).toBe('ok');

    const warn1 = evaluateTurnBudget(7, cfg, false); // projected 8/10 = 80%
    expect(warn1.status).toBe('warn');
    expect(warn1.decision).toBe('warn');
    expect(warn1.alert?.type).toBe('turn_limit_warn');

    const warn2 = evaluateTurnBudget(8, cfg, true); // already warned
    expect(warn2.status).toBe('warn');
    expect(warn2.decision).toBeUndefined();

    const exceeded = evaluateTurnBudget(10, cfg, true); // projected 11/10
    expect(exceeded.status).toBe('exceeded');
    expect(exceeded.decision).toBe('block');
    expect(exceeded.alert?.type).toBe('turn_limit_exceeded');
    expect(exceeded.reason).toContain('Safe Pause');

    const noGuidanceCfg = BudgetSchema.parse({
      session_limit_usd: 1.0,
      safe_pause_guidance: false,
    });
    const budgetExceeded = evaluateBudget(1.0, 0.05, noGuidanceCfg, true);
    expect(budgetExceeded.reason).not.toContain('Safe Pause');
  });
});

describe('Anti-Bloat / Bureaucracy Detector Edge Cases', () => {
  it('flags oversized HANDOFF.md writes while allowing concise handoffs', () => {
    const cfg = BloatDetectionSchema.parse({
      enabled: true,
      max_handoff_bytes: 1024,
      action: 'block',
    });

    const smallWrite = evaluateBloatDetection(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: 'C:\\repo\\HANDOFF.md',
        rawInputChars: 600,
      }),
      [],
      cfg,
    );
    expect(smallWrite.triggered).toBe(false);

    const hugeWrite = evaluateBloatDetection(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: 'C:\\repo\\HANDOFF.md',
        rawInputChars: 25_000,
      }),
      [],
      cfg,
    );
    expect(hugeWrite.triggered).toBe(true);
    expect(hugeWrite.decision).toBe('block');
    expect(hugeWrite.alert?.ruleId).toBe('bloat-handoff-size');
  });

  it('detects consecutive doc/receipt churn and resets when code is edited or window expires', () => {
    const cfg = BloatDetectionSchema.parse({
      enabled: true,
      max_doc_writes_without_code: 3,
      doc_window_seconds: 120,
      action: 'warn',
    });
    const now = 1_700_000_000_000;

    const docHistory: HistoricalToolEvent[] = [
      { actionType: 'file_write', target: '/repo/receipt-3.json', normalizedHash: 'a', isError: false, createdAt: now - 5_000 },
      { actionType: 'file_write', target: '/repo/POLICY.md', normalizedHash: 'b', isError: false, createdAt: now - 10_000 },
      { actionType: 'file_write', target: '/repo/notes.md', normalizedHash: 'c', isError: false, createdAt: now - 15_000 },
    ];

    const churn = evaluateBloatDetection(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: '/repo/receipt-4.json',
        timestamp: now,
      }),
      docHistory,
      cfg,
    );
    expect(churn.triggered).toBe(true);
    expect(churn.decision).toBe('warn');
    expect(churn.alert?.ruleId).toBe('bloat-doc-churn');

    // Editing a real source file resets the streak
    const withCodeEdit: HistoricalToolEvent[] = [
      docHistory[0],
      { actionType: 'file_write', target: '/repo/src/index.ts', normalizedHash: 'd', isError: false, createdAt: now - 8_000 },
      docHistory[1],
      docHistory[2],
    ];
    const resetRes = evaluateBloatDetection(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: '/repo/receipt-4.json',
        timestamp: now,
      }),
      withCodeEdit,
      cfg,
    );
    expect(resetRes.triggered).toBe(false);

    // Expired doc writes outside window do not trigger
    const expiredHistory: HistoricalToolEvent[] = docHistory.map((h) => ({
      ...h,
      createdAt: now - 200_000,
    }));
    const expiredRes = evaluateBloatDetection(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: '/repo/receipt-4.json',
        timestamp: now,
      }),
      expiredHistory,
      cfg,
    );
    expect(expiredRes.triggered).toBe(false);
  });
});

describe('Heavy Command Concurrency Guard (Unit + Stale Lock + CLI E2E)', () => {
  it('blocks a second heavy command when max_concurrent=1, allows light commands, and rejects bad regex config', () => {
    const cfg = ConcurrencyGuardSchema.parse({
      enabled: true,
      max_concurrent: 1,
      action: 'block',
    });

    const inFlight = [
      { sessionId: 'lane-a', target: 'pnpm run build', createdAt: 1_700_000_000_000 },
    ];

    const blockedHeavy = evaluateConcurrencyGuard(
      makeEvent({ sessionId: 'lane-b', target: 'npx playwright test --grep vrt' }),
      inFlight,
      cfg,
    );
    expect(blockedHeavy.triggered).toBe(true);
    expect(blockedHeavy.decision).toBe('block');
    expect(blockedHeavy.alert?.type).toBe('concurrency_limit');

    const allowedLight = evaluateConcurrencyGuard(
      makeEvent({ sessionId: 'lane-b', target: 'pnpm vitest run tests/budget.test.ts' }),
      inFlight,
      cfg,
    );
    expect(allowedLight.triggered).toBe(false);

    expect(() =>
      parseConfigYaml(`
version: 1
concurrency_guard:
  enabled: true
  patterns:
    - "[invalid-regex"
`),
    ).toThrow(/Invalid regex pattern/);
  });

  it('enforces cross-lane heavy lock in SQLite, releases on PostToolUse, and ignores stale locks', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');
    fs.writeFileSync(
      path.join(dir, 'hookguard.yaml'),
      `version: 1
concurrency_guard:
  enabled: true
  max_concurrent: 1
  stale_after_seconds: 60
  action: block
`,
      'utf8',
    );

    const runCli = (cmd: 'check' | 'log', payload: Record<string, unknown>) =>
      spawnSync(process.execPath, [CLI_PATH, cmd], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        env: { ...process.env, HOOKGUARD_DB: dbPath },
      });

    // Lane A starts heavy build -> allowed
    const laneAStart = runCli('check', {
      conversationId: 'lane-a',
      hookEventName: 'PreToolUse',
      cwd: dir,
      toolCall: { id: 'build-1', name: 'run_command', args: { CommandLine: 'next build' } },
    });
    expect(laneAStart.status).toBe(0);
    expect(JSON.parse(laneAStart.stdout.trim()).decision).toBe('allow');

    // Lane B tries heavy build while Lane A is still running -> denied
    const laneBBlocked = runCli('check', {
      conversationId: 'lane-b',
      hookEventName: 'PreToolUse',
      cwd: dir,
      toolCall: { id: 'build-2', name: 'run_command', args: { CommandLine: 'docker compose build' } },
    });
    expect(laneBBlocked.status).toBe(0);
    expect(JSON.parse(laneBBlocked.stdout.trim()).decision).toBe('deny');

    // Lane A completes build via PostToolUse -> releases slot
    const laneADone = runCli('log', {
      conversationId: 'lane-a',
      hookEventName: 'PostToolUse',
      cwd: dir,
      toolCall: { id: 'build-1', name: 'run_command', args: { CommandLine: 'next build' } },
      output: 'Build succeeded',
    });
    expect(laneADone.status).toBe(0);

    // Lane B retries heavy build -> now allowed!
    const laneBAllowed = runCli('check', {
      conversationId: 'lane-b',
      hookEventName: 'PreToolUse',
      cwd: dir,
      toolCall: { id: 'build-3', name: 'run_command', args: { CommandLine: 'docker compose build' } },
    });
    expect(laneBAllowed.status).toBe(0);
    expect(JSON.parse(laneBAllowed.stdout.trim()).decision).toBe('allow');

    // Stale lock test: backdate Lane B's in-flight command beyond stale_after_seconds (60s)
    const db = openDatabase(dbPath);
    try {
      db.prepare("UPDATE tool_events SET created_at = created_at - 120000 WHERE session_id = 'lane-b'").run();
    } finally {
      db.close();
    }

    // Lane C should NOT be deadlocked by stale Lane B command
    const laneCAllowed = runCli('check', {
      conversationId: 'lane-c',
      hookEventName: 'PreToolUse',
      cwd: dir,
      toolCall: { id: 'build-4', name: 'run_command', args: { CommandLine: 'playwright test' } },
    });
    expect(laneCAllowed.status).toBe(0);
    expect(JSON.parse(laneCAllowed.stdout.trim()).decision).toBe('allow');
  });
});

describe('Legacy SQLite Migration & Multi-Lane Git Worktree Project Rollup', () => {
  it('migrates a legacy v1 SQLite database without losing existing rows', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'legacy.db');

    // Create a legacy DB lacking project_id, estimated_cached_tokens, and completed_at
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        agent TEXT NOT NULL,
        workspace_path TEXT NOT NULL,
        model_name TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        total_calls INTEGER NOT NULL DEFAULT 0,
        blocked_calls INTEGER NOT NULL DEFAULT 0,
        warned_calls INTEGER NOT NULL DEFAULT 0,
        loop_alerts INTEGER NOT NULL DEFAULT 0,
        estimated_input_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
        budget_limit_usd REAL NOT NULL DEFAULT 5.0,
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE tool_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        tool_call_id TEXT,
        phase TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        action_type TEXT NOT NULL,
        target TEXT NOT NULL,
        normalized_hash TEXT NOT NULL,
        decision TEXT NOT NULL,
        matched_rule_id TEXT,
        reason TEXT,
        is_error INTEGER NOT NULL DEFAULT 0,
        error_summary TEXT,
        estimated_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        tool_event_id INTEGER,
        type TEXT NOT NULL,
        severity TEXT NOT NULL,
        rule_id TEXT,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        metadata_json TEXT,
        created_at INTEGER NOT NULL
      );
      INSERT INTO sessions VALUES (
        'legacy-sess', 'claude-code', '/legacy/repo', NULL, 'active',
        5, 1, 0, 0, 8000, 1000, 0.04, 5.0, 1700000000000, 1700000005000
      );
    `);
    rawDb.close();

    // Opening via openDatabase() should migrate cleanly
    const migrated = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(migrated);
      const sess = repo.getSession('legacy-sess');
      expect(sess).toBeDefined();
      expect(sess?.total_calls).toBe(5);
      expect(sess?.estimated_cached_tokens).toBe(0);

      const rollups = repo.listProjectRollups();
      expect(rollups).toHaveLength(1);
      expect(rollups[0].projectId).toBe('/legacy/repo');
      expect(rollups[0].totalCalls).toBe(5);
    } finally {
      migrated.close();
    }
  });

  it('groups Coordinator + parallel Git worktree lanes under one project rollup and exposes /api/projects', async () => {
    const baseDir = makeTempDir();
    const repoRoot = path.join(baseDir, 'my-product');
    const laneA = path.join(baseDir, 'my-product-lane-a');
    const laneB = path.join(baseDir, 'my-product-lane-b');

    fs.mkdirSync(path.join(repoRoot, '.git', 'worktrees', 'lane-a'), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, '.git', 'worktrees', 'lane-b'), { recursive: true });
    fs.mkdirSync(laneA, { recursive: true });
    fs.mkdirSync(laneB, { recursive: true });

    fs.writeFileSync(
      path.join(laneA, '.git'),
      `gitdir: ${path.join(repoRoot, '.git', 'worktrees', 'lane-a')}\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(laneB, '.git'),
      `gitdir: ${path.join(repoRoot, '.git', 'worktrees', 'lane-b')}\n`,
      'utf8',
    );

    const rootId = resolveProjectId(repoRoot);
    expect(resolveProjectId(laneA)).toBe(rootId);
    expect(resolveProjectId(laneB)).toBe(rootId);

    const dbPath = path.join(baseDir, 'rollup.db');
    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const config = HookGuardConfigSchema.parse({
        budget: { estimation: { cached_context_growth_per_call: 1000 } },
      });

      for (const [sid, cwd] of [
        ['coord-1', repoRoot],
        ['lane-a-1', laneA],
        ['lane-b-1', laneB],
      ] as const) {
        const ev = makeEvent({ sessionId: sid, cwd });
        const res = evaluateHookEvent(ev, config, {
          recentEvents: [],
          sessionSpentUsd: 0,
          sessionAlreadyWarned: false,
          sessionCallCount: 2,
        });
        repo.recordPreToolEvent(ev, res, computeTargetHash(ev.actionType, ev.target), 5.0, 4);
      }

      const rollups = repo.listProjectRollups();
      expect(rollups).toHaveLength(1);
      expect(rollups[0].projectId).toBe(rootId);
      expect(rollups[0].laneCount).toBe(3);
      expect(rollups[0].totalCalls).toBe(3);
      expect(rollups[0].estimatedCachedTokens).toBe(6000);
    } finally {
      db.close();
    }

    // Verify /api/projects endpoint returns the rollup
    const server = createDashboardServer({
      host: '127.0.0.1',
      port: 0,
      cwd: repoRoot,
      dbPath,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const resp = await fetch(`http://127.0.0.1:${port}/api/projects`);
      expect(resp.status).toBe(200);
      const data = (await resp.json()) as { projects: Array<{ laneCount: number; projectId: string }> };
      expect(data.projects).toHaveLength(1);
      expect(data.projects[0].laneCount).toBe(3);
      expect(data.projects[0].projectId).toBe(rootId);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sanitizeSessionTitle, type NormalizedHookEvent } from '../src/adapters/types.js';
import { evaluateStoredPreEventsReplay } from '../src/commands/test.js';
import { getDefaultConfig } from '../src/config/defaults.js';
import { evaluateTokenMisuse, isProductiveProgress } from '../src/engine/token-misuse.js';
import { computeTargetHash } from '../src/engine/loop-detector.js';
import { parseSessionTitleFromJsonl } from '../src/engine/usage-ingestor.js';
import { isGlobalAgentConfigOrHomePath } from '../src/utils/project.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(prefix = 'hookguard-v056-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

describe('v0.5.6 — 1. Unified (global) Project Rollups Without Mutating sessions.project_id', () => {
  it('merges ~/.gemini/config, brain/<id>/scratch, and ~/.claude into one (global) rollup while keeping raw project_id intact for workspace_jail', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'global-rollup.db');
    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const now = Date.now();
      const baseEval = {
        decision: 'allow' as const,
        alerts: [],
        estimatedInputTokens: 1000,
        estimatedOutputTokens: 200,
        estimatedCostUsd: 0.05,
      };

      const home = os.homedir();
      const globalPaths = [
        { id: 'sess-gemini-cfg', cwd: path.join(home, '.gemini', 'config') },
        {
          id: 'sess-brain-1',
          cwd: path.join(home, '.gemini', 'antigravity', 'brain', '9875bf19-90a9-4d69-bbb7-2d3b3c6e23fe', 'scratch'),
        },
        {
          id: 'sess-brain-2',
          cwd: path.join(home, '.gemini', 'antigravity', 'brain', 'ec3283b2-d498-4061-b08b-5ae1ad1dc1a7', 'scratch'),
        },
        { id: 'sess-claude-cfg', cwd: path.join(home, '.claude') },
      ];

      for (let i = 0; i < globalPaths.length; i++) {
        const g = globalPaths[i]!;
        repo.recordPreToolEvent(
          {
            agent: 'antigravity',
            phase: 'pre',
            sessionId: g.id,
            toolName: 'run_command',
            actionType: 'shell',
            target: 'echo ok',
            cwd: g.cwd,
            rawInputChars: 10,
            rawOutputChars: 0,
            isError: false,
            timestamp: now - i * 1000,
          },
          baseEval,
          `hash_${i}`,
          50,
          5,
        );
      }

      const realRepoDir = path.join(dir, 'my-real-repo');
      fs.mkdirSync(realRepoDir, { recursive: true });
      repo.recordPreToolEvent(
        {
          agent: 'antigravity',
          phase: 'pre',
          sessionId: 'sess-real',
          toolName: 'run_command',
          actionType: 'shell',
          target: 'pnpm test',
          cwd: realRepoDir,
          rawInputChars: 10,
          rawOutputChars: 0,
          isError: false,
          timestamp: now + 1000,
        },
        baseEval,
        'hash_real',
        50,
        5,
      );

      const rollups = repo.listProjectRollupsPaginated({ limit: 10, now: now + 2000 });
      expect(rollups.total).toBe(2);
      const globalBucket = rollups.projects.find((p) => p.projectId === '(global)');
      expect(globalBucket).toBeDefined();
      expect(globalBucket!.laneCount).toBe(4);
      expect(globalBucket!.totalCalls).toBe(4);
      expect(globalBucket!.totalCostUsd).toBeCloseTo(0.2, 4);

      // Raw sessions.project_id must NEVER be overwritten with '(global)'
      for (const g of globalPaths) {
        const stored = repo.getSession(g.id)!;
        expect(stored.project_id).not.toBe('(global)');
        expect(isGlobalAgentConfigOrHomePath(stored.project_id)).toBe(true);
      }

      // Filtering sessions by project='(global)' must return all 4 sessions
      const filtered = repo.listSessionsPaginated({ project: '(global)', limit: 20 });
      expect(filtered.total).toBe(4);
      expect(filtered.sessions.map((s) => s.id).sort()).toEqual(
        globalPaths.map((g) => g.id).sort(),
      );
    } finally {
      db.close();
    }
  });
});

describe('v0.5.6 — 2. Stateful Timeline Reconstruction in hookguard test --replay', () => {
  it('reconstructs prior recentEvents, spend, call count, tokens, and alerts strictly before each event without future leakage', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'replay-stateful.db');
    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const config = getDefaultConfig();
      config.budget.session_limit_usd = 10;
      config.budget.warn_at_percent = 80;
      config.budget.block_at_percent = 100;
      config.budget.on_exceed = 'block';
      config.token_misuse.enabled = true;
      config.token_misuse.zero_progress_call_threshold = 3;
      config.token_misuse.zero_progress_token_threshold = 10_000;
      config.token_misuse.misuse_action = 'warn';
      config.loop_detection.enabled = true;
      config.loop_detection.max_repeated_failures = 2;
      config.loop_detection.action = 'block';

      const t0 = Date.parse('2026-12-23T08:00:00.000Z');
      const sid = 'replay-state-sess';

      // Events 1..3: read-only calls accumulating 12,000 tokens (under budget $10)
      for (let i = 1; i <= 3; i++) {
        repo.recordPreToolEvent(
          {
            agent: 'antigravity',
            phase: 'pre',
            sessionId: sid,
            toolCallId: `c${i}`,
            toolName: 'read_file',
            actionType: 'file_read',
            target: path.join(dir, `f${i}.ts`),
            cwd: dir,
            rawInputChars: 100,
            rawOutputChars: 0,
            isError: false,
            timestamp: t0 + i * 1000,
          },
          {
            decision: 'allow',
            alerts: [],
            estimatedInputTokens: 4_000,
            estimatedOutputTokens: 0,
            estimatedCostUsd: 0.01,
          },
          `h_read_${i}`,
          10,
          2,
        );
      }

      // Event 4: crosses zero_progress_call_threshold (3) AND tokens (12,000 >= 10,000) -> warn token-zero-progress-burn
      repo.recordPreToolEvent(
        {
          agent: 'antigravity',
          phase: 'pre',
          sessionId: sid,
          toolCallId: 'c4',
          toolName: 'call_mcp_tool',
          actionType: 'mcp',
          target: 'mizito/get_task',
          cwd: dir,
          rawInputChars: 100,
          rawOutputChars: 0,
          isError: false,
          timestamp: t0 + 4000,
        },
        {
          decision: 'warn',
          matchedRuleId: 'token-zero-progress-burn',
          reason: 'zero progress',
          alerts: [
            {
              type: 'token_misuse',
              severity: 'warn',
              ruleId: 'token-zero-progress-burn',
              title: 'Zero progress',
              message: 'zero progress',
            },
          ],
          estimatedInputTokens: 4_000,
          estimatedOutputTokens: 0,
          estimatedCostUsd: 0.01,
        },
        'h_mcp_get',
        10,
        2,
      );

      // Events 5..6: two failing shell calls, then Event 7 triggers repeated failure loop block
      const brokenHash = computeTargetHash('shell', 'npm run broken-check');
      for (let i = 5; i <= 6; i++) {
        repo.recordPreToolEvent(
          {
            agent: 'antigravity',
            phase: 'pre',
            sessionId: sid,
            toolCallId: `c${i}`,
            toolName: 'run_command',
            actionType: 'shell',
            target: 'npm run broken-check',
            cwd: dir,
            rawInputChars: 20,
            rawOutputChars: 0,
            isError: false,
            timestamp: t0 + i * 1000,
          },
          {
            decision: 'allow',
            alerts: [],
            estimatedInputTokens: 100,
            estimatedOutputTokens: 0,
            estimatedCostUsd: 0.01,
          },
          brokenHash,
          10,
          2,
        );
        repo.recordPostToolEvent(
          {
            agent: 'antigravity',
            phase: 'post',
            sessionId: sid,
            toolCallId: `c${i}`,
            toolName: 'run_command',
            actionType: 'shell',
            target: 'npm run broken-check',
            cwd: dir,
            rawInputChars: 20,
            rawOutputChars: 10,
            isError: true,
            errorSummary: 'exit 1',
            timestamp: t0 + i * 1000 + 500,
          },
          brokenHash,
          { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0 },
          10,
        );
      }

      // Event 7: loop-repeated-failures block + huge future cost on Event 8 MUST NOT leak back to Events 1..6!
      repo.recordPreToolEvent(
        {
          agent: 'antigravity',
          phase: 'pre',
          sessionId: sid,
          toolCallId: 'c7',
          toolName: 'run_command',
          actionType: 'shell',
          target: 'npm run broken-check',
          cwd: dir,
          rawInputChars: 20,
          rawOutputChars: 0,
          isError: false,
          timestamp: t0 + 7000,
        },
        {
          decision: 'block',
          matchedRuleId: 'loop-repeated-failures',
          reason: 'repeated failure loop',
          alerts: [
            {
              type: 'loop_detected',
              severity: 'critical',
              ruleId: 'loop-repeated-failures',
              title: 'Loop',
              message: 'loop',
            },
          ],
          estimatedInputTokens: 100,
          estimatedOutputTokens: 0,
          estimatedCostUsd: 15, // exceeds $10 budget only AFTER event 7
        },
        brokenHash,
        10,
        2,
      );

      // Event 8: AFTER event 7 pushed spend to $15.06 > $10 -> budget block
      repo.recordPreToolEvent(
        {
          agent: 'antigravity',
          phase: 'pre',
          sessionId: sid,
          toolCallId: 'c8',
          toolName: 'run_command',
          actionType: 'shell',
          target: 'echo after-budget',
          cwd: dir,
          rawInputChars: 20,
          rawOutputChars: 0,
          isError: false,
          timestamp: t0 + 8000,
        },
        {
          decision: 'block',
          matchedRuleId: 'budget-limit-exceeded',
          reason: 'budget exceeded',
          alerts: [
            {
              type: 'budget_exceeded',
              severity: 'critical',
              ruleId: 'budget-limit-exceeded',
              title: 'Budget exceeded',
              message: 'budget exceeded',
            },
          ],
          estimatedInputTokens: 100,
          estimatedOutputTokens: 0,
          estimatedCostUsd: 0.01,
        },
        'h_after',
        10,
        2,
      );

      const preEvents = repo.listToolEvents({ sessionId: sid, limit: 50 }).filter((e) => e.phase === 'pre');
      const diff = evaluateStoredPreEventsReplay(repo, preEvents, config, { fallbackCwd: dir });
      expect(diff.changes).toEqual([]);
      expect(diff.newlyBlocked).toBe(0);
      expect(diff.newlyWarned).toBe(0);
      expect(diff.newlyAllowed).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe('v0.5.6 — 3. Safe Mutating-Only MCP Progress in token-misuse', () => {
  it('counts only explicit mutating MCP verbs after "/" as progress and still warns on read-only MCP burn', () => {
    const mutating = [
      'mizito/create_task',
      'mizito/update_task',
      'github/edit_issue',
      'slack/send_message',
      'jira/add_comment',
      'mizito/set_checklist_item',
      'mizito/move_task',
      'mizito/complete_task',
      'mizito/reopen_task',
      'mizito/restore_task',
      'ci/deploy_staging',
      'github/mergePullRequest',
      'mizito/deleteTask',
      'fs/write_blob',
      'mizito/CREATE_TASK',
    ];
    for (const tool of mutating) {
      expect(isProductiveProgress('mcp', tool), `Expected mutating MCP tool to count: ${tool}`).toBe(
        true,
      );
    }

    const nonMutating = [
      'mizito/get_task',
      'mizito/list_tasks',
      'mizito/search_tasks',
      'mizito/read_chat',
      'web/fetch_url',
      'mizito/whoami',
      'mizito/health_check',
      'mizito/get_update_status',
      'mizito/settings_list',
      'crm/address_lookup',
      'ops/movement_report',
      'ops/assignment_list',
      'ops/closure_log',
      'sec/writer_info',
    ];
    for (const tool of nonMutating) {
      expect(
        isProductiveProgress('mcp', tool),
        `Expected read-only/ambiguous MCP tool NOT to count: ${tool}`,
      ).toBe(false);
    }

    // Documentation writes still do not count, source-code writes still count
    expect(isProductiveProgress('file_write', 'src/index.ts')).toBe(true);
    expect(isProductiveProgress('file_write', 'README.md')).toBe(false);

    // End-to-end check inside evaluateTokenMisuse:
    const cfg = {
      enabled: true,
      max_step_tokens: 100_000,
      spike_action: 'warn' as const,
      zero_progress_call_threshold: 3,
      zero_progress_token_threshold: 5_000,
      misuse_action: 'warn' as const,
      warn_cooldown_calls: 10,
    };
    const ev: NormalizedHookEvent = {
      agent: 'antigravity',
      phase: 'pre',
      sessionId: 'mcp-burn',
      toolName: 'call_mcp_tool',
      actionType: 'mcp',
      target: 'mizito/get_task',
      cwd: '/repo',
      rawInputChars: 50,
      rawOutputChars: 0,
      isError: false,
      timestamp: Date.now(),
    };
    const est = { inputTokens: 1_000, cachedInputTokens: 5_000, outputTokens: 100, costUsd: 0.01 };

    // 3 read-only MCP calls MUST still trigger token-zero-progress-burn
    const readHistory = [1, 2, 3].map((i) => ({
      toolName: 'call_mcp_tool',
      actionType: 'mcp' as const,
      target: 'mizito/list_tasks',
      normalizedHash: `h${i}`,
      decision: 'allow' as const,
      matchedRuleId: null,
      isError: false,
      createdAt: i,
    }));
    const warnRes = evaluateTokenMisuse(ev, est, readHistory, 50_000, cfg);
    expect(warnRes.triggered).toBe(true);
    expect(warnRes.alerts[0]?.ruleId).toBe('token-zero-progress-burn');

    // A mutating MCP call resets the counter so subsequent 2 read-only calls do NOT warn
    const afterMutationHistory = [
      readHistory[0]!,
      readHistory[1]!,
      {
        toolName: 'call_mcp_tool',
        actionType: 'mcp' as const,
        target: 'mizito/update_task',
        normalizedHash: 'h_upd',
        decision: 'allow' as const,
        matchedRuleId: null,
        isError: false,
        createdAt: 4,
      },
      readHistory[2]!,
    ];
    const okRes = evaluateTokenMisuse(ev, est, afterMutationHistory, 50_000, cfg);
    expect(okRes.triggered).toBe(false);
  });
});

describe('v0.5.6 — 4. Claude Code 128KB Title Extraction & ANSI/Control Sanitization', () => {
  it('skips isMeta, file-history-snapshot, and progress entries beyond 32KB and strips ANSI/control chars', () => {
    const dir = makeTempDir();
    const transcriptPath = path.join(dir, 'claude-large-head.jsonl');

    const snapshotLine = JSON.stringify({
      type: 'file-history-snapshot',
      payload: 's'.repeat(20_000),
      title: 'SHOULD_BE_IGNORED_SNAPSHOT',
    });
    const progressLine = JSON.stringify({
      type: 'progress',
      payload: 'p'.repeat(20_000),
      title: 'SHOULD_BE_IGNORED_PROGRESS',
    });
    const metaUserLine = JSON.stringify({
      type: 'user',
      isMeta: true,
      message: { role: 'user', content: 'SHOULD_BE_IGNORED_META' },
    });
    const realUserLine = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: '\u001b[31mFix\u001b[0m \u0007auth\u0000 token refresh\nloop\tbug',
      },
    });

    // Ensure realUserLine sits past 36KB (beyond legacy 32KB limit) and inside 128KB
    fs.writeFileSync(
      transcriptPath,
      `${[snapshotLine, progressLine, metaUserLine, realUserLine].join('\n')}\n`,
      'utf8',
    );
    expect(fs.statSync(transcriptPath).size).toBeGreaterThan(36 * 1024);

    const extracted = parseSessionTitleFromJsonl(transcriptPath);
    expect(extracted).toBe('Fix auth token refresh loop bug');

    expect(
      sanitizeSessionTitle('\u001b[1;32mRefactor\u001b[0m\u0000 \u0008API\u001b]0;xterm\u0007 v2'),
    ).toBe('Refactor API v2');
  });
});

describe('v0.5.6 — 5. hookguard status --alerts, --session, --blocked & Safe LIKE Escaping', () => {
  it('supports --alerts (clamped 1..500), --blocked, and --session prefix lookup with SQL LIKE wildcard escaping', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'status-cli.db');
    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      const now = Date.now();
      const targetSid = 'abcd1234-5678-90ef-1111-222233334444';

      repo.recordPreToolEvent(
        {
          agent: 'antigravity',
          phase: 'pre',
          sessionId: targetSid,
          toolCallId: 't1',
          toolName: 'run_command',
          actionType: 'shell',
          target: 'rm -rf ./dist',
          cwd: dir,
          rawInputChars: 13,
          rawOutputChars: 0,
          isError: false,
          timestamp: now,
        },
        {
          decision: 'block',
          matchedRuleId: 'block-rm-rf',
          reason: 'Blocked destructive delete',
          alerts: [
            {
              type: 'security_block',
              severity: 'critical',
              ruleId: 'block-rm-rf',
              title: 'Blocked',
              message: 'Blocked rm -rf',
            },
          ],
          estimatedInputTokens: 100,
          estimatedOutputTokens: 0,
          estimatedCostUsd: 0.01,
        },
        'h_blk',
        50,
        3,
      );

      // Add 8 alerts across another session to verify --alerts > 5 works
      for (let i = 0; i < 8; i++) {
        repo.recordPreToolEvent(
          {
            agent: 'claude-code',
            phase: 'pre',
            sessionId: 'other-session-9999',
            toolCallId: `o${i}`,
            toolName: 'Bash',
            actionType: 'shell',
            target: `cat .env #${i}`,
            cwd: dir,
            rawInputChars: 10,
            rawOutputChars: 0,
            isError: false,
            timestamp: now + i + 1,
          },
          {
            decision: 'warn',
            matchedRuleId: 'warn-env-in-command',
            reason: `warn ${i}`,
            alerts: [
              {
                type: 'security_warn',
                severity: 'warn',
                ruleId: 'warn-env-in-command',
                title: 'Env warn',
                message: `Env warning ${i}`,
              },
            ],
            estimatedInputTokens: 100,
            estimatedOutputTokens: 0,
            estimatedCostUsd: 0.01,
          },
          `h_warn_${i}`,
          50,
          3,
        );
      }

      // Direct unit check on SQL LIKE wildcard escaping in resolveSessionByIdOrPrefix and findSessionsByIdOrPrefix
      expect(repo.resolveSessionByIdOrPrefix('%')).toBeUndefined();
      expect(repo.resolveSessionByIdOrPrefix('____')).toBeUndefined();
      expect(repo.resolveSessionByIdOrPrefix('abcd1234')?.id).toBe(targetSid);
      expect(repo.findSessionsByIdOrPrefix('%').session).toBeUndefined();
      expect(repo.findSessionsByIdOrPrefix('%').ambiguous).toBeUndefined();
      expect(repo.findSessionsByIdOrPrefix('____').session).toBeUndefined();
      expect(repo.findSessionsByIdOrPrefix('abcd1234').session?.id).toBe(targetSid);
    } finally {
      db.close();
    }

    const env = {
      ...process.env,
      HOOKGUARD_DB: dbPath,
      HOOKGUARD_HOME: dir,
      HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB: 'off',
    };

    const alertsRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'status', '--alerts', '8', '--blocked', '--json'],
      { cwd: dir, encoding: 'utf8', env },
    );
    expect(alertsRes.status).toBe(0);
    const alertsJson = JSON.parse(alertsRes.stdout) as {
      alerts: Array<{ type: string }>;
      blockedEvents: Array<{ matched_rule_id: string; session_id: string }>;
    };
    expect(alertsJson.alerts.length).toBe(8);
    expect(alertsJson.blockedEvents.length).toBe(1);
    expect(alertsJson.blockedEvents[0]?.matched_rule_id).toBe('block-rm-rf');

    const sessRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'status', '--session', 'abcd1234', '--json'],
      { cwd: dir, encoding: 'utf8', env },
    );
    expect(sessRes.status).toBe(0);
    const sessJson = JSON.parse(sessRes.stdout) as {
      session: { id: string };
      events: Array<{ decision: string; matched_rule_id: string }>;
      alerts: Array<{ rule_id: string }>;
    };
    expect(sessJson.session.id).toBe('abcd1234-5678-90ef-1111-222233334444');
    expect(sessJson.events.length).toBe(1);
    expect(sessJson.events[0]?.decision).toBe('block');
    expect(sessJson.alerts[0]?.rule_id).toBe('block-rm-rf');

    // Wildcard prefix '%' must return non-zero exit code (must NOT match all sessions!)
    const wildRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'status', '--session', '%', '--json'],
      { cwd: dir, encoding: 'utf8', env },
    );
    expect(wildRes.status).toBe(1);
    expect(JSON.parse(wildRes.stdout).ok).toBe(false);
  });
});

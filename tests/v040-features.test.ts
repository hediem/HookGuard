import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyToolAction,
  type EvaluationResult,
  type NormalizedHookEvent,
} from '../src/adapters/types.js';
import { loadConfig } from '../src/config/loader.js';
import {
  BudgetSchema,
  HookGuardConfigSchema,
  NotificationsSchema,
  TokenMisuseSchema,
} from '../src/config/schema.js';
import { estimateEventCost } from '../src/engine/budget.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';
import type { HistoricalToolEvent } from '../src/engine/loop-detector.js';
import { evaluateTokenMisuse } from '../src/engine/token-misuse.js';
import { createDashboardServer } from '../src/server/app.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';
import {
  buildWebhookPayload,
  detectWebhookProvider,
  dispatchWebhookNotification,
  sendWebhookRequest,
} from '../src/utils/notifier.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(prefix = 'hookguard-v040-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeEvent(overrides: Partial<NormalizedHookEvent> = {}): NormalizedHookEvent {
  return {
    agent: 'claude-code',
    phase: 'pre',
    sessionId: 'v040-sess',
    toolName: 'Bash',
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

describe('1. Token Spike & Progress-Aware Behavioral Misuse Detector', () => {
  it('flags single-step token spikes on oversized inputs and PostToolUse outputs', () => {
    const budgetCfg = BudgetSchema.parse({});
    const misuseCfg = TokenMisuseSchema.parse({
      enabled: true,
      max_step_tokens: 10000,
      spike_action: 'warn',
    });

    // Oversized input (~80,000 chars => >20k tokens)
    const hugePre = makeEvent({ rawInputChars: 80_000 });
    const preEst = estimateEventCost(hugePre, budgetCfg);
    const preRes = evaluateTokenMisuse(hugePre, preEst, [], 0, misuseCfg);
    expect(preRes.triggered).toBe(true);
    expect(preRes.decision).toBe('warn');
    expect(preRes.alerts[0]?.type).toBe('token_spike');

    // Oversized PostToolUse output (~60,000 chars => 15k tokens)
    const hugePost = makeEvent({ phase: 'post', rawInputChars: 20, rawOutputChars: 60_000 });
    const postEst = estimateEventCost(hugePost, budgetCfg);
    const postRes = evaluateTokenMisuse(hugePost, postEst, [], 0, misuseCfg);
    expect(postRes.triggered).toBe(true);
    expect(postRes.alerts[0]?.type).toBe('token_spike');
  });

  it('defaults misuse_action to warn while blocking zero-progress token burn when misuse_action is block (NEVER penalizing productive coders)', () => {
    expect(TokenMisuseSchema.parse({}).misuse_action).toBe('warn');

    const defaultWarnConfig = HookGuardConfigSchema.parse({
      token_misuse: {
        enabled: true,
        zero_progress_call_threshold: 5,
        zero_progress_token_threshold: 50_000,
      },
    });
    const config = HookGuardConfigSchema.parse({
      token_misuse: {
        enabled: true,
        zero_progress_call_threshold: 5,
        zero_progress_token_threshold: 50_000,
        misuse_action: 'block',
      },
    });

    const spinningHistory: HistoricalToolEvent[] = [
      { actionType: 'shell', target: 'git status', normalizedHash: 'h1', isError: false, createdAt: 1005 },
      { actionType: 'file_read', target: 'src/a.ts', normalizedHash: 'h2', isError: false, createdAt: 1004 },
      { actionType: 'file_write', target: 'NOTES.md', normalizedHash: 'h3', isError: false, createdAt: 1003 },
      { actionType: 'shell', target: 'ls -la', normalizedHash: 'h4', isError: false, createdAt: 1002 },
      { actionType: 'file_read', target: 'src/b.ts', normalizedHash: 'h5', isError: false, createdAt: 1001 },
    ];

    // Default behavior warns rather than hard-blocking read-heavy investigation sessions
    const warnedSpin = evaluateHookEvent(makeEvent({ target: 'pwd' }), defaultWarnConfig, {
      recentEvents: spinningHistory,
      sessionSpentUsd: 0.2,
      sessionAlreadyWarned: false,
      sessionTotalTokens: 60_000,
    });
    expect(warnedSpin.decision).toBe('warn');
    expect(warnedSpin.matchedRuleId).toBe('token-zero-progress-burn');

    // 5 non-code calls + 60k tokens with zero source-code edits => BLOCKED
    const blockedSpin = evaluateHookEvent(makeEvent({ target: 'pwd' }), config, {
      recentEvents: spinningHistory,
      sessionSpentUsd: 0.2,
      sessionAlreadyWarned: false,
      sessionTotalTokens: 60_000,
    });
    expect(blockedSpin.decision).toBe('block');
    expect(blockedSpin.matchedRuleId).toBe('token-zero-progress-burn');
    expect(blockedSpin.alerts.some((a) => a.type === 'token_misuse')).toBe(true);

    // Power user with 500,000 tokens who edited a real code file 2 calls ago => ALLOWED (0 false positives!)
    const productiveHistory: HistoricalToolEvent[] = [
      { actionType: 'shell', target: 'pnpm test', normalizedHash: 'p1', isError: false, createdAt: 2003 },
      { actionType: 'file_read', target: 'src/app.ts', normalizedHash: 'p2', isError: false, createdAt: 2002 },
      { actionType: 'file_write', target: 'src/app.ts', normalizedHash: 'p3', isError: false, createdAt: 2001 },
      ...spinningHistory,
    ];
    const allowedPowerUser = evaluateHookEvent(makeEvent({ target: 'pnpm typecheck' }), config, {
      recentEvents: productiveHistory,
      sessionSpentUsd: 1.5,
      sessionAlreadyWarned: false,
      sessionTotalTokens: 500_000,
    });
    expect(allowedPowerUser.decision).toBe('allow');

    // A turn that is itself writing source code is also never blocked by zero-progress check
    const activeCodeWrite = evaluateHookEvent(
      makeEvent({ toolName: 'Write', actionType: 'file_write', target: 'src/fix.ts' }),
      config,
      {
        recentEvents: spinningHistory,
        sessionSpentUsd: 0.2,
        sessionAlreadyWarned: false,
        sessionTotalTokens: 60_000,
      },
    );
    expect(activeCodeWrite.decision).toBe('allow');
  });

  it('ignores UI/meta/bookkeeping tools and blocked events without cascading, while catching real zero-progress loops', () => {
    // TodoWrite must classify as 'other' (not 'file_write')
    const todoClassified = classifyToolAction('TodoWrite', { todos: [{ text: 'ship release' }] });
    expect(todoClassified.actionType).toBe('other');

    const config = HookGuardConfigSchema.parse({
      token_misuse: {
        enabled: true,
        zero_progress_call_threshold: 5,
        zero_progress_token_threshold: 50_000,
        misuse_action: 'block',
      },
    });

    // End-to-end SQLite history with 3 real operational commands, 9 UI/bookkeeping tools, and 4 blocked calls
    const dir = makeTempDir();
    const db = openDatabase(path.join(dir, 'misuse.db'));
    try {
      const repo = new HookGuardRepository(db);
      const record = (
        toolName: string,
        actionType: 'shell' | 'file_read' | 'file_write' | 'mcp' | 'other',
        target: string,
        decision: 'allow' | 'block' = 'allow',
      ) => {
        const ev = makeEvent({
          sessionId: 'deploy-sess',
          toolName,
          actionType,
          target,
          timestamp: Date.now(),
        });
        const res: EvaluationResult = {
          decision,
          alerts: [],
          estimatedInputTokens: 2000,
          estimatedCachedTokens: 0,
          estimatedOutputTokens: 100,
          estimatedCostUsd: 0.01,
        };
        repo.recordPreToolEvent(ev, res, `${toolName}:${target}`, 5.0, 2);
      };

      // 3 operational deploy/release commands
      record('run_command', 'shell', 'git push origin main --follow-tags');
      record('run_command', 'shell', 'gh run watch --exit-status');
      record('run_command', 'shell', 'npm view hookguard-cli version');

      // 9 UI/meta/bookkeeping tool calls across agents
      for (const metaTool of [
        'update_focus',
        'update_steps',
        'TodoWrite',
        'TaskUpdate',
        'TaskCreate',
        'TaskList',
        'TaskGet',
        'ask_question',
        'update_plan',
      ]) {
        const c = classifyToolAction(metaTool, {});
        record(metaTool, c.actionType, c.target);
      }

      // 4 previously blocked commands (must not cascade the counter)
      record('run_command', 'shell', 'rm -rf /tmp/build', 'block');
      record('run_command', 'shell', 'rm -rf /tmp/cache', 'block');
      record('read_file', 'file_read', '.env', 'block');
      record('run_command', 'shell', 'cat .en*', 'block');

      const recent = repo.getRecentEvents('deploy-sess', 100);
      expect(recent.length).toBe(16);

      // Only 3 unblocked operational calls (< threshold 5) => ALLOWED!
      const deployNext = evaluateHookEvent(
        makeEvent({ sessionId: 'deploy-sess', toolName: 'run_command', actionType: 'shell', target: 'docker logs app' }),
        config,
        {
          recentEvents: recent,
          sessionSpentUsd: 0.3,
          sessionAlreadyWarned: false,
          sessionTotalTokens: 90_000,
        },
      );
      expect(deployNext.decision).toBe('allow');

      // Add 2 more real unblocked operational calls => now 5 operational calls (>= threshold 5)
      record('run_command', 'shell', 'docker logs app');
      record('run_command', 'shell', 'ssh prod "systemctl status app"');
      const recentAtThreshold = repo.getRecentEvents('deploy-sess', 100);

      // Calling a UI/bookkeeping tool like update_steps or ask_question must NEVER be blocked even above threshold
      const metaCallAboveThreshold = evaluateHookEvent(
        makeEvent({ sessionId: 'deploy-sess', toolName: 'update_steps', actionType: 'other', target: '' }),
        config,
        {
          recentEvents: recentAtThreshold,
          sessionSpentUsd: 0.4,
          sessionAlreadyWarned: false,
          sessionTotalTokens: 95_000,
        },
      );
      expect(metaCallAboveThreshold.decision).toBe('allow');

      // Next operational call with 5+ unblocked operational calls and zero code edits IS blocked
      const realSpinBlocked = evaluateHookEvent(
        makeEvent({ sessionId: 'deploy-sess', toolName: 'run_command', actionType: 'shell', target: 'curl localhost:8080/health' }),
        config,
        {
          recentEvents: recentAtThreshold,
          sessionSpentUsd: 0.4,
          sessionAlreadyWarned: false,
          sessionTotalTokens: 95_000,
        },
      );
      expect(realSpinBlocked.decision).toBe('block');
      expect(realSpinBlocked.matchedRuleId).toBe('token-zero-progress-burn');
    } finally {
      db.close();
    }
  });
});

describe('2. Team Policy Inheritance (extends:)', () => {
  it('merges multi-level extended configs, overrides rules by ID, and detects circular/missing extends', async () => {
    const dir = makeTempDir();
    const orgBase = path.join(dir, 'org-base.yaml');
    const teamBase = path.join(dir, 'team-base.yaml');
    const projectCfg = path.join(dir, 'hookguard.yaml');

    fs.writeFileSync(
      orgBase,
      `version: 1
presets:
  - recommended
  - autonomous
budget:
  session_limit_usd: 10.0
rules:
  - id: org-custom-rule
    target: command
    match:
      prefix: "deploy-prod"
    action: block
    message: "Org blocked deploy-prod"
`,
      'utf8',
    );

    fs.writeFileSync(
      teamBase,
      `version: 1
extends: ./org-base.yaml
presets:
  - database-safe
rules:
  - id: team-rule
    target: command
    match:
      prefix: "redis-cli FLUSHALL"
    action: block
    message: "Team blocked FLUSHALL"
`,
      'utf8',
    );

    fs.writeFileSync(
      projectCfg,
      `version: 1
extends:
  - ./team-base.yaml
budget:
  warn_at_percent: 75
rules:
  - id: org-custom-rule
    target: command
    match:
      prefix: "deploy-prod"
    action: warn
    message: "Project downgraded deploy-prod to warn"
`,
      'utf8',
    );

    const { config } = await loadConfig(dir);
    expect(config.presets).toEqual(['recommended', 'autonomous', 'database-safe']);
    expect(config.budget.session_limit_usd).toBe(10.0);
    expect(config.budget.warn_at_percent).toBe(75);
    expect(config.rules).toHaveLength(2);
    expect(config.rules.find((r) => r.id === 'org-custom-rule')?.action).toBe('warn');
    expect(config.rules.find((r) => r.id === 'team-rule')?.action).toBe('block');

    // Circular extends detection
    const cycA = path.join(dir, 'cyc-a.yaml');
    const cycB = path.join(dir, 'cyc-b.yaml');
    fs.writeFileSync(cycA, 'version: 1\nextends: ./cyc-b.yaml\n', 'utf8');
    fs.writeFileSync(cycB, 'version: 1\nextends: ./cyc-a.yaml\n', 'utf8');
    await expect(loadConfig(dir, cycA)).rejects.toThrow(/Circular config extends detected/);

    // Missing file detection
    const missingCfg = path.join(dir, 'missing-ext.yaml');
    fs.writeFileSync(missingCfg, 'version: 1\nextends: ./does-not-exist.yaml\n', 'utf8');
    await expect(loadConfig(dir, missingCfg)).rejects.toThrow(/Extended config file not found/);
  });

  it('prevents overriding locked: true base rules in validation AND keeps them fail-closed in hookguard check', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'locked.db');
    const strictBase = path.join(dir, 'strict-team.yaml');
    const childOverride = path.join(dir, 'hookguard.yaml');

    fs.writeFileSync(
      strictBase,
      `version: 1
rules:
  - id: strict-prod-guard
    locked: true
    target: command
    match:
      prefix: "ssh prod-"
    action: block
    message: "Locked team policy: direct SSH to prod is forbidden."
  - id: flexible-dev-guard
    locked: false
    target: command
    match:
      prefix: "ssh dev-"
    action: warn
    message: "Dev SSH warning"
`,
      'utf8',
    );

    // Overriding flexible-dev-guard (locked: false) succeeds
    fs.writeFileSync(
      childOverride,
      `version: 1
extends: ./strict-team.yaml
rules:
  - id: flexible-dev-guard
    enabled: false
    target: command
    match:
      prefix: "ssh dev-"
    action: allow
    message: "Allowed in this repo"
`,
      'utf8',
    );
    const allowedOverride = await loadConfig(dir, childOverride);
    expect(allowedOverride.config.rules.find((r) => r.id === 'flexible-dev-guard')?.enabled).toBe(
      false,
    );

    // Attempting to weaken/disable strict-prod-guard (locked: true) throws in strict validation (doctor / UI)
    fs.writeFileSync(
      childOverride,
      `version: 1
extends: ./strict-team.yaml
rules:
  - id: strict-prod-guard
    enabled: false
    target: command
    match:
      prefix: "ssh prod-"
    action: allow
    message: "Bypass attempt"
`,
      'utf8',
    );
    await expect(loadConfig(dir, childOverride)).rejects.toThrow(
      /Cannot override locked rule "strict-prod-guard"/,
    );

    // And at runtime in `hookguard check`, it fails CLOSED (keeps strict-prod-guard enforced!)
    const cliRes = spawnSync(process.execPath, [CLI_PATH, 'check'], {
      cwd: dir,
      input: JSON.stringify({
        conversationId: 'locked-e2e',
        hookEventName: 'PreToolUse',
        cwd: dir,
        toolCall: { id: 'c1', name: 'run_command', args: { CommandLine: 'ssh prod-db-1' } },
      }),
      encoding: 'utf8',
      env: { ...process.env, HOOKGUARD_DB: dbPath },
    });
    expect(cliRes.status).toBe(0);
    expect(JSON.parse(cliRes.stdout.trim()).decision).toBe('deny');
    expect(cliRes.stderr).toContain('Cannot override locked rule "strict-prod-guard"');
  });
});

describe('3. Allow-Once Leases (SQLite Expiry + CLI E2E + Dashboard API)', () => {
  it('consumes a single-use lease once via CLI E2E and re-blocks on the second attempt', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    const runCheck = (cmd: string) =>
      spawnSync(process.execPath, [CLI_PATH, 'check'], {
        cwd: dir,
        input: JSON.stringify({
          conversationId: 'allow-once-sess',
          hookEventName: 'PreToolUse',
          cwd: dir,
          toolCall: { id: `c_${Math.random()}`, name: 'run_command', args: { CommandLine: cmd } },
        }),
        encoding: 'utf8',
        env: { ...process.env, HOOKGUARD_DB: dbPath },
      });

    // 1. Blocked initially
    const first = runCheck('rm -rf ./dist');
    expect(JSON.parse(first.stdout.trim()).decision).toBe('deny');

    // 2. Grant allow-once via CLI
    const grantCli = spawnSync(
      process.execPath,
      [CLI_PATH, 'allow-once', '--cmd', 'rm -rf ./dist', '--ttl', '120', '--json'],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, HOOKGUARD_DB: dbPath },
      },
    );
    expect(grantCli.status).toBe(0);
    expect(JSON.parse(grantCli.stdout).ok).toBe(true);

    // 3. Next matching invocation is ALLOWED (consumes lease)
    const second = runCheck('rm -rf ./dist');
    expect(JSON.parse(second.stdout.trim()).decision).toBe('allow');

    // 4. Subsequent invocation is BLOCKED again
    const third = runCheck('rm -rf ./dist');
    expect(JSON.parse(third.stdout.trim()).decision).toBe('deny');
  });

  it('rejects expired leases and exposes /api/allow-once endpoints on the dashboard server', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    const db = openDatabase(dbPath);
    try {
      const repo = new HookGuardRepository(db);
      repo.createAllowOnceGrant({
        actionType: 'shell',
        target: 'git reset --hard',
        ttlSeconds: 10,
        now: 1_000_000,
      });
      // Expired at 1_010_000; consuming at 1_020_000 must return undefined
      expect(repo.consumeAllowOnceGrant('shell', 'git reset --hard', 1_020_000)).toBeUndefined();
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
      const postRes = await fetch(`${base}/api/allow-once`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
        body: JSON.stringify({ actionType: 'shell', target: 'rm -rf ./build', ttlSeconds: 300 }),
      });
      expect(postRes.status).toBe(200);

      const listRes = await fetch(`${base}/api/allow-once`);
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { grants: Array<{ target: string }> };
      expect(listBody.grants).toHaveLength(1);
      expect(listBody.grants[0]?.target).toBe('rm -rf ./build');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('4. Background Webhook Notifications', () => {
  it('formats Slack, Discord, Telegram, and Generic payloads, redacts DLP secrets, and delivers asynchronously', async () => {
    const blockResult: EvaluationResult = {
      decision: 'block',
      matchedRuleId: 'dlp-github-token',
      reason: 'Secret DLP detected GitHub token',
      alerts: [
        {
          type: 'secret_dlp',
          severity: 'critical',
          ruleId: 'dlp-github-token',
          title: 'Secret DLP',
          message: 'Redacted',
        },
      ],
      estimatedInputTokens: 1500,
      estimatedOutputTokens: 20,
      estimatedCostUsd: 0.005,
    };

    const rawSecret = ['ghp_', '1234567890abcdefghijklmnopqrstuvwxyz'].join('');
    const dlpEvent = makeEvent({ target: `curl -H "Authorization: token ${rawSecret}"` });
    const cfg = NotificationsSchema.parse({
      enabled: true,
      webhook_url: 'https://hooks.slack.com/services/T00/B00/XX',
      telegram_chat_id: '12345',
    });

    expect(detectWebhookProvider('https://hooks.slack.com/services/T/B/X')).toBe('slack');
    expect(detectWebhookProvider('https://discord.com/api/webhooks/1/abc')).toBe('discord');
    expect(detectWebhookProvider('https://api.telegram.org/bot123/sendMessage')).toBe('telegram');
    expect(detectWebhookProvider('https://example.com/hook')).toBe('generic');

    const slackBody = buildWebhookPayload(
      'https://hooks.slack.com/services/T/B/X',
      dlpEvent,
      blockResult,
      cfg,
    );
    expect(typeof slackBody.text).toBe('string');
    expect(JSON.stringify(slackBody)).not.toContain(rawSecret);

    const tgBody = buildWebhookPayload(
      'https://api.telegram.org/bot123/sendMessage',
      dlpEvent,
      blockResult,
      cfg,
    );
    expect(tgBody.chat_id).toBe('12345');

    // Verify real HTTP delivery (both direct and detached background process)
    const received: Array<Record<string, unknown>> = [];
    const receiver = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });

    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', () => resolve()));
    const addr = receiver.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const localUrl = `http://127.0.0.1:${port}/webhook`;

    try {
      const genericBody = buildWebhookPayload(localUrl, dlpEvent, blockResult, cfg);
      const ok = await sendWebhookRequest(localUrl, genericBody, 2000);
      expect(ok).toBe(true);
      expect(received).toHaveLength(1);
      expect(received[0]?.source).toBe('hookguard');
      expect(JSON.stringify(received[0])).not.toContain(rawSecret);

      // Test detached fire-and-forget subprocess delivery
      const dispatched = dispatchWebhookNotification(
        makeEvent({ target: 'rm -rf /' }),
        { ...blockResult, matchedRuleId: 'block-rm-rf', alerts: [] },
        NotificationsSchema.parse({ enabled: true, webhook_url: localUrl }),
      );
      expect(dispatched).toBe(true);

      const deadline = Date.now() + 3000;
      while (received.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(received.length).toBe(2);
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });
});

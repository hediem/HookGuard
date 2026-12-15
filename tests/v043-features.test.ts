import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyToolAction, isBookkeepingOrMetaTool, type NormalizedHookEvent } from '../src/adapters/types.js';
import { initHookGuard, uninstallHookGuard } from '../src/commands/init.js';
import { runPruneCommand } from '../src/commands/prune.js';
import { getDefaultConfig } from '../src/config/defaults.js';
import { TokenMisuseSchema } from '../src/config/schema.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';
import type { HistoricalToolEvent } from '../src/engine/loop-detector.js';
import { evaluateTokenMisuse } from '../src/engine/token-misuse.js';
import { createDashboardServer } from '../src/server/app.js';
import { openDatabase } from '../src/storage/db.js';
import { HookGuardRepository } from '../src/storage/repository.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-v043-'));
  tempDirs.push(dir);
  return dir;
}

function makeEvent(overrides: Partial<NormalizedHookEvent> = {}): NormalizedHookEvent {
  return {
    agent: 'antigravity',
    phase: 'pre',
    sessionId: 'v043-sess',
    toolName: 'run_command',
    actionType: 'shell',
    target: 'gh pr view 123',
    cwd: '/repo',
    rawInputChars: 120,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});

describe('HookGuard v0.4.3 Dogfooding Fixes & CLI/Dashboard Upgrades', () => {
  it('applies warn_cooldown_calls to token-zero-progress-burn in warn mode while keeping block mode strict', () => {
    const warnCfg = TokenMisuseSchema.parse({
      enabled: true,
      zero_progress_call_threshold: 5,
      zero_progress_token_threshold: 50_000,
      misuse_action: 'warn',
      warn_cooldown_calls: 4,
    });

    const estimate = { inputTokens: 2000, cachedInputTokens: 0, outputTokens: 200, costUsd: 0.01 };
    const baseHistory: HistoricalToolEvent[] = Array.from({ length: 5 }, (_, i) => ({
      toolName: 'run_command',
      actionType: 'shell',
      target: `cmd-${i}`,
      normalizedHash: `h-${i}`,
      decision: 'allow',
      matchedRuleId: null,
      isError: false,
      createdAt: Date.now() - (i + 1) * 1000,
    }));

    // First crossing triggers a warning
    const first = evaluateTokenMisuse(makeEvent(), estimate, baseHistory, 60_000, warnCfg);
    expect(first.triggered).toBe(true);
    expect(first.decision).toBe('warn');

    // Immediately subsequent calls within cooldown (0..3 operational calls since last warn) are suppressed
    const afterWarn1: HistoricalToolEvent[] = [
      {
        toolName: 'run_command',
        actionType: 'shell',
        target: 'warned-cmd',
        normalizedHash: 'hw',
        decision: 'warn',
        matchedRuleId: 'token-zero-progress-burn',
        isError: false,
        createdAt: Date.now(),
      },
      ...baseHistory,
    ];
    const suppressed = evaluateTokenMisuse(makeEvent(), estimate, afterWarn1, 62_000, warnCfg);
    expect(suppressed.triggered).toBe(false);

    // Once cooldown (4 new operational calls) elapses without a code write, reminder fires again
    const fourMoreAllowed: HistoricalToolEvent[] = [
      ...Array.from({ length: 4 }, (_, i) => ({
        toolName: 'run_command',
        actionType: 'shell' as const,
        target: `next-${i}`,
        normalizedHash: `hn-${i}`,
        decision: 'allow' as const,
        matchedRuleId: null,
        isError: false,
        createdAt: Date.now() + (i + 1) * 100,
      })),
      ...afterWarn1,
    ];
    const reminder = evaluateTokenMisuse(makeEvent(), estimate, fourMoreAllowed, 70_000, warnCfg);
    expect(reminder.triggered).toBe(true);
    expect(reminder.decision).toBe('warn');

    // Block mode never suppresses subsequent violating calls
    const blockCfg = { ...warnCfg, misuse_action: 'block' as const };
    const blocked = evaluateTokenMisuse(makeEvent(), estimate, afterWarn1, 62_000, blockCfg);
    expect(blocked.triggered).toBe(true);
    expect(blocked.decision).toBe('block');
  });

  it('does not misclassify webview_browser or browser tools as file_read', () => {
    const classified = classifyToolAction('webview_browser', { action: 'click', ref: 'btn-1' });
    expect(classified.actionType).toBe('other');
    expect(classified.target).toBe('');
    expect(isBookkeepingOrMetaTool('webview_browser', classified.actionType, classified.target)).toBe(true);

    // Real file view tools still classify as file_read
    const realView = classifyToolAction('view_file', { Path: 'src/index.ts' });
    expect(realView.actionType).toBe('file_read');
    expect(realView.target).toBe('src/index.ts');
  });

  it('avoids multiline deploy false positives on warn-env-in-command while catching real .env stdout reads', () => {
    const cfg = getDefaultConfig();
    const ctx = { recentEvents: [], sessionSpentUsd: 0, sessionAlreadyWarned: false };

    const deployScript = [
      'set -e',
      'cat > /tmp/app/Dockerfile <<EOF',
      'FROM node:22-alpine',
      'COPY dist /app/dist',
      'EOF',
      "sed -i 's/^IMAGE_VERSION=.*/IMAGE_VERSION=v0.0.23/' .env",
      'docker compose up -d',
    ].join('\n');

    const deployRes = evaluateHookEvent(makeEvent({ target: deployScript }), cfg, ctx);
    expect(deployRes.decision).toBe('allow');

    // Direct .env inspection still triggers warn-env-in-command
    const inspectRes = evaluateHookEvent(makeEvent({ target: 'Get-Content .env' }), cfg, ctx);
    expect(inspectRes.decision).toBe('warn');
    expect(inspectRes.matchedRuleId).toBe('warn-env-in-command');

    const sedPrintRes = evaluateHookEvent(makeEvent({ target: "sed -n '1,10p' .env" }), cfg, ctx);
    expect(sedPrintRes.decision).toBe('warn');
    expect(sedPrintRes.matchedRuleId).toBe('warn-env-in-command');
  });

  it('allows writing placeholder .env.example files while still blocking real secrets via DLP and symlinks to .env', () => {
    const dir = makeTempDir();
    const cfg = getDefaultConfig();
    const ctx = { recentEvents: [], sessionSpentUsd: 0, sessionAlreadyWarned: false };

    // Safe placeholder write to .env.example is allowed
    const safeWrite = evaluateHookEvent(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: path.join(dir, '.env.example'),
        contentPreview: 'OPENAI_API_KEY=your_api_key_here\nPORT=3000\n',
        cwd: dir,
      }),
      cfg,
      ctx,
    );
    expect(safeWrite.decision).toBe('allow');

    // Writing a real secret into .env.example is blocked by Secret DLP
    const realKey = ['sk-proj-', 'AbCdEfGhIjKlMnOpQrStUvWxYz123456'].join('');
    const leakWrite = evaluateHookEvent(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: path.join(dir, '.env.example'),
        contentPreview: `OPENAI_API_KEY=${realKey}\n`,
        cwd: dir,
      }),
      cfg,
      ctx,
    );
    expect(leakWrite.decision).toBe('block');
    expect(leakWrite.matchedRuleId).toBe('dlp-openai-anthropic-key');

    // Writing to actual .env remains blocked by protect-env-files
    const realEnvWrite = evaluateHookEvent(
      makeEvent({
        toolName: 'write_file',
        actionType: 'file_write',
        target: path.join(dir, '.env'),
        contentPreview: 'PORT=3000\n',
        cwd: dir,
      }),
      cfg,
      ctx,
    );
    expect(realEnvWrite.decision).toBe('block');
    expect(realEnvWrite.matchedRuleId).toBe('protect-env-files');
  });

  it('protects all 8 agents hook files from tampering and supports auto-detect global init + clean uninstall', () => {
    const cfg = getDefaultConfig();
    const ctx = { recentEvents: [], sessionSpentUsd: 0, sessionAlreadyWarned: false };

    for (const protectedPath of [
      '/home/dev/.gemini/config/hooks.json',
      '/home/dev/.gemini/settings.json',
      '/repo/.opencode/hooks.json',
      '/repo/.windsurf/hooks.json',
      '/repo/.clinerules/hooks/hooks.json',
      '/home/dev/.cline/hooks.json',
    ]) {
      const writeRes = evaluateHookEvent(
        makeEvent({ toolName: 'write_file', actionType: 'file_write', target: protectedPath }),
        cfg,
        ctx,
      );
      expect(writeRes.decision, `Expected tamper block on ${protectedPath}`).toBe('block');
      expect(writeRes.matchedRuleId).toBe('protect-hookguard-files');
    }

    const fakeHome = makeTempDir();
    const hgHome = path.join(fakeHome, '.hookguard');
    // Pre-create .gemini and .cline with existing user settings to verify global auto-detect & safe uninstall
    fs.mkdirSync(path.join(fakeHome, '.gemini'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, '.gemini', 'settings.json'),
      JSON.stringify({ theme: 'Ocean' }, null, 2),
    );
    fs.mkdirSync(path.join(fakeHome, '.cline'), { recursive: true });

    const prevHgHome = process.env.HOOKGUARD_HOME;
    process.env.HOOKGUARD_HOME = hgHome;
    try {
      const initRes = initHookGuard({ homeDir: fakeHome, global: true, agent: 'all' });
      expect(initRes.updatedFiles).toContain(path.join(fakeHome, '.gemini', 'settings.json'));
      expect(initRes.updatedFiles).toContain(path.join(fakeHome, '.cline', 'hooks.json'));
      // Should NOT create .codeium/windsurf when Windsurf wasn't installed
      expect(fs.existsSync(path.join(fakeHome, '.codeium', 'windsurf', 'hooks.json'))).toBe(false);

      const uninstRes = uninstallHookGuard({
        homeDir: fakeHome,
        global: true,
        agent: 'all',
        removeConfig: true,
      });
      expect(uninstRes.removedConfigPath).toBe(path.join(hgHome, 'hookguard.yaml'));

      // User's existing theme setting in .gemini/settings.json must remain intact
      const geminiAfter = JSON.parse(
        fs.readFileSync(path.join(fakeHome, '.gemini', 'settings.json'), 'utf8'),
      );
      expect(geminiAfter.theme).toBe('Ocean');
      expect(JSON.stringify(geminiAfter)).not.toContain('hookguard ');
    } finally {
      if (prevHgHome === undefined) delete process.env.HOOKGUARD_HOME;
      else process.env.HOOKGUARD_HOME = prevHgHome;
    }
  });

  it('extends capped sessions via CLI/API and prunes old SQLite records', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');
    const cfgPath = path.join(dir, 'hookguard.yaml');
    fs.writeFileSync(
      cfgPath,
      [
        'version: 1',
        'mode: enforce',
        'budget:',
        '  enabled: true',
        '  session_limit_usd: 5.0',
        '  max_calls_per_session: 2',
        '  on_exceed: block',
      ].join('\n'),
      'utf8',
    );

    const db = openDatabase(dbPath);
    const repo = new HookGuardRepository(db);
    const oldTs = Date.now() - 40 * 86_400_000;

    // Insert an old session (40 days old) for prune verification
    repo.recordPreToolEvent(
      makeEvent({ sessionId: 'old-session-40d', timestamp: oldTs }),
      {
        decision: 'allow',
        alerts: [],
        estimatedInputTokens: 100,
        estimatedOutputTokens: 20,
        estimatedCostUsd: 0.001,
      },
      'h-old',
      5.0,
      5,
    );

    // Insert a capped active session (2 / 2 calls)
    for (let i = 0; i < 2; i++) {
      repo.recordPreToolEvent(
        makeEvent({ sessionId: 'capped-sess-1234', target: `echo ${i}` }),
        {
          decision: 'allow',
          alerts: [],
          estimatedInputTokens: 100,
          estimatedOutputTokens: 20,
          estimatedCostUsd: 0.001,
        },
        `h-${i}`,
        5.0,
        5,
      );
    }
    db.close();

    // Dashboard HTTP extend endpoint
    const server = createDashboardServer({
      host: '127.0.0.1',
      port: 0,
      cwd: dir,
      configPath: cfgPath,
      dbPath,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/api/sessions/capped-sess/extend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-HookGuard-Request': '1' },
        body: JSON.stringify({ addCalls: 5, addBudgetUsd: 2.5 }),
      });
      expect(resp.status).toBe(200);
      const body = (await resp.json()) as { ok: boolean; session: { extra_calls: number; budget_limit_usd: number } };
      expect(body.ok).toBe(true);
      expect(body.session.extra_calls).toBe(5);
      expect(body.session.budget_limit_usd).toBe(7.5);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Verify 3rd call now passes via CLI check because extra_calls (+5) lifted cap from 2 to 7
    const checkRes = spawnSync(process.execPath, [CLI_PATH, 'check', '--config', cfgPath], {
      cwd: dir,
      input: JSON.stringify({
        conversationId: 'capped-sess-1234',
        hookEventName: 'PreToolUse',
        toolCall: { id: 'c3', name: 'run_command', args: { CommandLine: 'echo third' } },
      }),
      encoding: 'utf8',
      env: { ...process.env, HOOKGUARD_DB: dbPath },
    });
    // Note: checkRes uses built dist/cli.js; we also test prune directly via runPruneCommand
    expect(checkRes.status).toBe(0);

    await runPruneCommand({ days: 30, dbPath, json: true });
    const dbVerify = openDatabase(dbPath);
    try {
      const repoVerify = new HookGuardRepository(dbVerify);
      expect(repoVerify.getSession('old-session-40d')).toBeUndefined();
      expect(repoVerify.getSession('capped-sess-1234')).toBeDefined();
    } finally {
      dbVerify.close();
    }
  });
});

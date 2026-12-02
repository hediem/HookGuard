import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectAdapter } from '../src/adapters/detect.js';
import type { EvaluationResult } from '../src/adapters/types.js';
import { initHookGuard } from '../src/commands/init.js';

const BLOCK_RESULT: EvaluationResult = {
  decision: 'block',
  reason: 'Blocked by HookGuard',
  matchedRuleId: 'block-rm-rf',
  alerts: [],
  estimatedInputTokens: 1500,
  estimatedOutputTokens: 20,
  estimatedCostUsd: 0.005,
};

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-more-adapters-'));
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

describe('Additional Agent Adapters (Gemini CLI, OpenCode, Windsurf, Cline / Roo Code)', () => {
  it('auto-detects and parses Gemini CLI BeforeTool / AfterTool payloads', () => {
    const payload = {
      session_id: 'gem-1',
      hook_event_name: 'BeforeTool',
      tool_name: 'run_shell_command',
      tool_input: { command: 'rm -rf ./dist' },
      cwd: '/repo',
    };

    const adapter = detectAdapter(payload);
    expect(adapter.name).toBe('gemini-cli');

    const event = adapter.parse(payload);
    expect(event.agent).toBe('gemini-cli');
    expect(event.phase).toBe('pre');
    expect(event.actionType).toBe('shell');
    expect(event.target).toBe('rm -rf ./dist');

    const resp = adapter.formatPreToolResponse(BLOCK_RESULT);
    expect(resp.decision).toBe('deny');
    expect(resp.reason).toContain('HookGuard');
  });

  it('auto-detects and parses OpenCode tool.execute.before / after payloads', () => {
    const payload = {
      event: 'tool.execute.before',
      sessionID: 'oc-1',
      callID: 'call-9',
      tool: 'bash',
      args: { command: 'git push --force' },
      directory: '/repo',
    };

    const adapter = detectAdapter(payload);
    expect(adapter.name).toBe('opencode');

    const event = adapter.parse(payload);
    expect(event.agent).toBe('opencode');
    expect(event.sessionId).toBe('oc-1');
    expect(event.toolCallId).toBe('call-9');
    expect(event.actionType).toBe('shell');
    expect(event.target).toBe('git push --force');
  });

  it('auto-detects and parses Windsurf Cascade pre_run_command and pre_write_code payloads', () => {
    const shellPayload = {
      agent_action_name: 'pre_run_command',
      trajectory_id: 'ws-traj-1',
      execution_id: 'exec-1',
      tool_info: { command_line: 'rm -rf /tmp/x', cwd: '/repo' },
    };

    const adapter = detectAdapter(shellPayload);
    expect(adapter.name).toBe('windsurf');
    const shellEvent = adapter.parse(shellPayload);
    expect(shellEvent.actionType).toBe('shell');
    expect(shellEvent.target).toBe('rm -rf /tmp/x');

    const writeEvent = adapter.parse({
      agent_action_name: 'pre_write_code',
      trajectory_id: 'ws-traj-1',
      tool_info: { file_path: 'src/app.ts', content: 'export const x = 1;' },
    });
    expect(writeEvent.actionType).toBe('file_write');
    expect(writeEvent.target).toBe('src/app.ts');
    expect(writeEvent.contentPreview).toBe('export const x = 1;');
  });

  it('auto-detects and parses Cline / Roo Code PreToolUse payloads and formats cancel response', () => {
    const payload = {
      taskId: 'cline-task-42',
      hookName: 'PreToolUse',
      workspaceRoots: ['/repo'],
      preToolUse: {
        toolName: 'execute_command',
        parameters: { command: 'rm -rf ./build' },
      },
    };

    const adapter = detectAdapter(payload);
    expect(adapter.name).toBe('cline');

    const event = adapter.parse(payload);
    expect(event.agent).toBe('cline');
    expect(event.sessionId).toBe('cline-task-42');
    expect(event.actionType).toBe('shell');
    expect(event.target).toBe('rm -rf ./build');

    const resp = adapter.formatPreToolResponse(BLOCK_RESULT);
    expect(resp.cancel).toBe(true);
    expect(resp.errorMessage).toContain('HookGuard');
  });

  it('installs hooks via initHookGuard for gemini-cli, opencode, windsurf, and cline', () => {
    const dir = makeTempDir();

    initHookGuard({ cwd: dir, agent: 'gemini-cli' });
    initHookGuard({ cwd: dir, agent: 'opencode' });
    initHookGuard({ cwd: dir, agent: 'windsurf' });
    initHookGuard({ cwd: dir, agent: 'cline' });

    expect(
      fs.readFileSync(path.join(dir, '.gemini', 'settings.json'), 'utf8'),
    ).toContain('hookguard check --adapter gemini-cli');
    expect(
      fs.readFileSync(path.join(dir, '.opencode', 'hooks.json'), 'utf8'),
    ).toContain('hookguard check --adapter opencode');
    expect(
      fs.readFileSync(path.join(dir, '.windsurf', 'hooks.json'), 'utf8'),
    ).toContain('hookguard check --adapter windsurf');
    expect(
      fs.readFileSync(path.join(dir, '.clinerules', 'hooks', 'hooks.json'), 'utf8'),
    ).toContain('hookguard check --adapter cline');
  });
});

import { describe, expect, it } from 'vitest';
import { detectAdapter } from '../src/adapters/detect.js';
import type { EvaluationResult } from '../src/adapters/types.js';

const blockResult: EvaluationResult = {
  decision: 'block',
  reason: 'Blocked destructive command.',
  matchedRuleId: 'block-rm-rf',
  alerts: [],
  estimatedInputTokens: 1500,
  estimatedOutputTokens: 10,
  estimatedCostUsd: 0.005,
};

const warnResult: EvaluationResult = {
  ...blockResult,
  decision: 'warn',
  reason: 'Command reads .env file.',
};

const allowResult: EvaluationResult = {
  ...blockResult,
  decision: 'allow',
  reason: undefined,
};

describe('Hook Adapters', () => {
  it('detects and parses Claude Code PreToolUse payload', () => {
    const payload = {
      session_id: 'sess-123',
      hook_event_name: 'PreToolUse',
      cwd: '/repo/app',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf ./dist' },
      tool_use_id: 'toolu_01',
    };

    const adapter = detectAdapter(payload);
    expect(adapter.name).toBe('claude-code');

    const event = adapter.parse(payload);
    expect(event.agent).toBe('claude-code');
    expect(event.phase).toBe('pre');
    expect(event.sessionId).toBe('sess-123');
    expect(event.toolCallId).toBe('toolu_01');
    expect(event.actionType).toBe('shell');
    expect(event.target).toBe('rm -rf ./dist');

    expect(adapter.formatPreToolResponse(blockResult)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: '[HookGuard] Blocked destructive command.',
      },
    });
    expect(adapter.formatPreToolResponse(warnResult)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: '[HookGuard] Command reads .env file.',
      },
    });
    expect(adapter.formatPreToolResponse(allowResult)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
      },
    });
  });

  it('detects Claude Code PostToolUse error states', () => {
    const payload = {
      session_id: 'sess-123',
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'pnpm test' },
      tool_response: { exitCode: 1, stderr: 'AssertionError: expected 1 to be 2' },
    };

    const adapter = detectAdapter(payload);
    const event = adapter.parse(payload);
    expect(event.phase).toBe('post');
    expect(event.isError).toBe(true);
    expect(event.errorSummary).toContain('AssertionError');
  });

  it('detects and parses Antigravity PreToolUse & PostToolUse payloads', () => {
    const prePayload = {
      conversationId: 'conv-abc',
      hookEventName: 'PreToolUse',
      cwd: 'C:/repo/app',
      modelName: 'gemini-pro',
      toolCall: {
        id: 'call_42',
        name: 'run_command',
        args: { CommandLine: 'git push --force origin main' },
      },
    };

    const adapter = detectAdapter(prePayload);
    expect(adapter.name).toBe('antigravity');

    const preEvent = adapter.parse(prePayload);
    expect(preEvent.sessionId).toBe('conv-abc');
    expect(preEvent.toolCallId).toBe('call_42');
    expect(preEvent.actionType).toBe('shell');
    expect(preEvent.target).toBe('git push --force origin main');

    expect(adapter.formatPreToolResponse(blockResult)).toEqual({
      decision: 'deny',
      reason: '[HookGuard] Blocked destructive command.',
    });
    expect(adapter.formatPreToolResponse(warnResult)).toEqual({
      decision: 'force_ask',
      reason: '[HookGuard] Command reads .env file.',
    });
    expect(adapter.formatPreToolResponse(allowResult)).toEqual({
      decision: 'allow',
    });

    const postPayload = {
      ...prePayload,
      hookEventName: 'PostToolUse',
      error: 'exit status 1',
    };
    const postEvent = adapter.parse(postPayload);
    expect(postEvent.phase).toBe('post');
    expect(postEvent.isError).toBe(true);
    expect(postEvent.errorSummary).toBe('exit status 1');
  });

  it('classifies file read and write tools across agents', () => {
    const readPayload = {
      conversationId: 'conv-1',
      hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: 'C:\\app\\.env.local' } },
    };
    const writePayload = {
      session_id: 'sess-1',
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: { file_path: '/app/src/index.ts' },
    };

    expect(detectAdapter(readPayload).parse(readPayload).actionType).toBe('file_read');
    expect(detectAdapter(writePayload).parse(writePayload).actionType).toBe('file_write');
  });

  it('detects and parses Cursor beforeShellExecution, beforeReadFile, and afterShellExecution payloads', () => {
    const shellPayload = {
      hook_event_name: 'beforeShellExecution',
      conversation_id: 'cursor-conv-1',
      generation_id: 'gen-1',
      command: 'git push --force origin main',
      cwd: '/repo/app',
      workspace_roots: ['/repo/app'],
    };

    const adapter = detectAdapter(shellPayload);
    expect(adapter.name).toBe('cursor');

    const event = adapter.parse(shellPayload);
    expect(event.agent).toBe('cursor');
    expect(event.phase).toBe('pre');
    expect(event.sessionId).toBe('cursor-conv-1');
    expect(event.actionType).toBe('shell');
    expect(event.target).toBe('git push --force origin main');

    expect(adapter.formatPreToolResponse(blockResult)).toEqual({
      permission: 'deny',
      user_message: '[HookGuard] Blocked destructive command.',
      agent_message: '[HookGuard] Blocked destructive command.',
    });

    const readPayload = {
      hook_event_name: 'beforeReadFile',
      conversation_id: 'cursor-conv-1',
      file_path: '/repo/app/.env',
    };
    const readEvent = detectAdapter(readPayload).parse(readPayload);
    expect(readEvent.actionType).toBe('file_read');
    expect(readEvent.target).toBe('/repo/app/.env');

    const afterPayload = {
      hook_event_name: 'afterShellExecution',
      conversation_id: 'cursor-conv-1',
      command: 'pnpm test',
      exit_code: 1,
    };
    const afterEvent = detectAdapter(afterPayload).parse(afterPayload);
    expect(afterEvent.phase).toBe('post');
    expect(afterEvent.isError).toBe(true);
  });

  it('parses Codex CLI PreToolUse & PostToolUse payloads', () => {
    const prePayload = {
      thread_id: 'codex-thread-9',
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf ./build' },
      cwd: '/repo/app',
    };

    const adapter = detectAdapter(prePayload);
    expect(adapter.name).toBe('codex');

    const preEvent = adapter.parse(prePayload);
    expect(preEvent.agent).toBe('codex');
    expect(preEvent.sessionId).toBe('codex-thread-9');
    expect(preEvent.actionType).toBe('shell');
    expect(preEvent.target).toBe('rm -rf ./build');

    expect(adapter.formatPreToolResponse(blockResult)).toEqual({
      decision: 'deny',
      reason: '[HookGuard] Blocked destructive command.',
    });

    const postPayload = {
      ...prePayload,
      hook_event_name: 'PostToolUse',
      exit_code: 1,
      error: 'Test suite failed',
    };
    const postEvent = detectAdapter(postPayload, 'codex').parse(postPayload);
    expect(postEvent.phase).toBe('post');
    expect(postEvent.isError).toBe(true);
    expect(postEvent.errorSummary).toContain('Test suite failed');
  });

  it('extracts and sanitizes sessionTitle from Antigravity lastUserInput and other adapter prompt fields', () => {
    const agyPayload = {
      conversationId: 'conv-title-1',
      hookEventName: 'PreToolUse',
      lastUserInput:
        '<CONTEXT_SUMMARY>old context</CONTEXT_SUMMARY><USER_REQUEST>\nیک بهبود UX برای داشبورد:\nنمایش عنوان خوانا برای سشن‌ها\n</USER_REQUEST><ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>',
      toolCall: { id: 'c1', name: 'read_file', args: { Path: 'src/cli.ts' } },
    };
    const agyEvent = detectAdapter(agyPayload).parse(agyPayload);
    expect(agyEvent.agent).toBe('antigravity');
    expect(agyEvent.sessionTitle).toBe('یک بهبود UX برای داشبورد: نمایش عنوان خوانا برای سشن‌ها');

    const clinePayload = {
      taskId: 'cline-task-7',
      hookName: 'PreToolUse',
      task: 'Refactor authentication middleware and add unit tests for token expiry validation across routes',
      preToolUse: { toolName: 'execute_command', parameters: { command: 'pnpm test' } },
    };
    const clineEvent = detectAdapter(clinePayload).parse(clinePayload);
    expect(clineEvent.agent).toBe('cline');
    expect(clineEvent.sessionTitle).toBeDefined();
    expect(Array.from(clineEvent.sessionTitle!).length).toBeLessThanOrEqual(70);
    expect(clineEvent.sessionTitle!.endsWith('…')).toBe(true);
  });
});

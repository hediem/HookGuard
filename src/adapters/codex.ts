import {
  classifyToolAction,
  extractPayloadSessionTitle,
  extractToolOutputPreview,
  requiresInteractiveApproval,
  type EvaluationResult,
  type HookAdapter,
  type HookPhase,
  type NormalizedHookEvent,
} from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractCodexError(payload: Record<string, unknown>): {
  isError: boolean;
  errorSummary?: string;
} {
  const response = isRecord(payload.tool_response) ? payload.tool_response : {};
  const exitCode =
    typeof payload.exit_code === 'number'
      ? payload.exit_code
      : typeof response.exit_code === 'number'
        ? response.exit_code
        : typeof response.exitCode === 'number'
          ? response.exitCode
          : 0;

  const errorStr =
    (typeof payload.error === 'string' && payload.error.trim()) ||
    (typeof response.stderr === 'string' && response.stderr.trim()) ||
    (typeof response.error === 'string' && response.error.trim()) ||
    '';

  const isError =
    exitCode !== 0 ||
    errorStr.length > 0 ||
    payload.is_error === true ||
    response.is_error === true ||
    response.isError === true;

  if (!isError) {
    return { isError: false };
  }

  return {
    isError: true,
    errorSummary: (errorStr || `exit status ${exitCode}`).slice(0, 300),
  };
}

export const codexAdapter: HookAdapter = {
  name: 'codex',

  matches(payload: Record<string, unknown>): boolean {
    return (
      typeof payload.codex_session_id === 'string' ||
      typeof payload.thread_id === 'string' ||
      payload.agent === 'codex'
    );
  },

  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent {
    const eventName = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
    const phase: HookPhase =
      phaseOverride ?? (eventName === 'PostToolUse' ? 'post' : 'pre');

    const sessionId =
      (typeof payload.codex_session_id === 'string' && payload.codex_session_id) ||
      (typeof payload.thread_id === 'string' && payload.thread_id) ||
      (typeof payload.session_id === 'string' && payload.session_id) ||
      'codex-default-session';

    const toolCallId =
      (typeof payload.call_id === 'string' && payload.call_id) ||
      (typeof payload.tool_use_id === 'string' && payload.tool_use_id) ||
      undefined;

    const toolName =
      typeof payload.tool_name === 'string' && payload.tool_name.length > 0
        ? payload.tool_name
        : 'Bash';

    const toolInput = isRecord(payload.tool_input) ? payload.tool_input : {};
    const { actionType, target, contentPreview } = classifyToolAction(toolName, toolInput);

    const cwd =
      typeof payload.cwd === 'string' && payload.cwd.length > 0
        ? payload.cwd
        : process.cwd();

    const modelName = typeof payload.model === 'string' ? payload.model : undefined;
    const transcriptPath =
      (typeof payload.transcript_path === 'string' && payload.transcript_path) ||
      (typeof payload.rollout_path === 'string' && payload.rollout_path) ||
      (typeof payload.session_log_path === 'string' && payload.session_log_path) ||
      undefined;

    const rawInputChars = JSON.stringify(toolInput).length;
    const rawOutputChars =
      payload.tool_response !== undefined ? JSON.stringify(payload.tool_response).length : 0;

    const { isError, errorSummary } = extractCodexError(payload);

    return {
      agent: 'codex',
      phase,
      sessionId,
      sessionTitle: extractPayloadSessionTitle(payload),
      toolCallId,
      toolName,
      actionType,
      target,
      contentPreview,
      outputPreview: extractToolOutputPreview(payload),
      transcriptPath,
      cwd,
      modelName,
      rawInputChars,
      rawOutputChars,
      isError,
      errorSummary,
      timestamp: Date.now(),
    };
  },

  formatPreToolResponse(result: EvaluationResult, advisory?: string): Record<string, unknown> {
    const interactiveWarn = requiresInteractiveApproval(result);
    const decision =
      result.decision === 'block'
        ? 'deny'
        : interactiveWarn
          ? 'ask'
          : 'allow';

    const response: Record<string, unknown> = { decision };
    if (result.reason && decision !== 'allow') {
      response.reason = `[HookGuard] ${result.reason}`;
    }
    if (decision === 'allow') {
      const warnNote =
        result.decision === 'warn' && result.reason
          ? `[HookGuard Warning] ${result.reason}`
          : undefined;
      const combinedAdvisory = [warnNote, advisory].filter(Boolean).join('\n\n');
      if (combinedAdvisory) {
        response.hookSpecificOutput = {
          hookEventName: 'PreToolUse',
          additionalContext: combinedAdvisory,
        };
      }
    }
    return response;
  },

  formatPostToolResponse(advisory?: string): Record<string, unknown> {
    if (advisory) {
      return {
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: advisory,
        },
      };
    }
    return {};
  },
};

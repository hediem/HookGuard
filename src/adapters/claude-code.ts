import {
  classifyToolAction,
  detectSubagentInfo,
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

function extractClaudeError(toolResponse: unknown): { isError: boolean; errorSummary?: string } {
  if (!isRecord(toolResponse)) {
    return { isError: false };
  }

  const isErrorFlag =
    toolResponse.isError === true ||
    toolResponse.is_error === true ||
    (typeof toolResponse.exitCode === 'number' && toolResponse.exitCode !== 0) ||
    (typeof toolResponse.exit_code === 'number' && toolResponse.exit_code !== 0) ||
    toolResponse.interrupted === true;

  if (!isErrorFlag) {
    return { isError: false };
  }

  const summaryCandidate =
    (typeof toolResponse.stderr === 'string' && toolResponse.stderr.trim()) ||
    (typeof toolResponse.error === 'string' && toolResponse.error.trim()) ||
    (typeof toolResponse.message === 'string' && toolResponse.message.trim()) ||
    (typeof toolResponse.exitCode === 'number' ? `exit status ${toolResponse.exitCode}` : undefined) ||
    (typeof toolResponse.exit_code === 'number' ? `exit status ${toolResponse.exit_code}` : undefined) ||
    'tool execution failed';

  return {
    isError: true,
    errorSummary: summaryCandidate.slice(0, 300),
  };
}

export const claudeCodeAdapter: HookAdapter = {
  name: 'claude-code',

  matches(payload: Record<string, unknown>): boolean {
    return (
      typeof payload.session_id === 'string' ||
      typeof payload.tool_name === 'string' ||
      typeof payload.hook_event_name === 'string'
    );
  },

  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent {
    const eventName = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
    const phase: HookPhase =
      phaseOverride ?? (eventName === 'PostToolUse' ? 'post' : 'pre');

    const sessionId =
      typeof payload.session_id === 'string' && payload.session_id.length > 0
        ? payload.session_id
        : 'claude-default-session';

    const toolCallId =
      typeof payload.tool_use_id === 'string' ? payload.tool_use_id : undefined;

    const toolName =
      typeof payload.tool_name === 'string' && payload.tool_name.length > 0
        ? payload.tool_name
        : 'unknown';

    const toolInput = isRecord(payload.tool_input) ? payload.tool_input : {};
    const { actionType, target, contentPreview } = classifyToolAction(toolName, toolInput);

    const cwd =
      typeof payload.cwd === 'string' && payload.cwd.length > 0
        ? payload.cwd
        : process.cwd();

    const modelName =
      typeof payload.model === 'string' ? payload.model : undefined;
    const transcriptPath =
      typeof payload.transcript_path === 'string' && payload.transcript_path.length > 0
        ? payload.transcript_path
        : undefined;

    const rawInputChars = JSON.stringify(toolInput).length;
    const rawOutputChars =
      payload.tool_response !== undefined ? JSON.stringify(payload.tool_response).length : 0;

    const { isError, errorSummary } = extractClaudeError(payload.tool_response);
    const subagentInfo = detectSubagentInfo(payload, transcriptPath);

    return {
      agent: 'claude-code',
      phase,
      sessionId,
      sessionTitle: extractPayloadSessionTitle(payload),
      isSubagent: subagentInfo.isSubagent || undefined,
      parentSessionId: subagentInfo.parentSessionId,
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
    const permissionDecision =
      result.decision === 'block'
        ? 'deny'
        : interactiveWarn
          ? 'ask'
          : 'allow';

    const hookSpecificOutput: Record<string, unknown> = {
      hookEventName: 'PreToolUse',
      permissionDecision,
    };

    if (result.reason && permissionDecision !== 'allow') {
      hookSpecificOutput.permissionDecisionReason = `[HookGuard] ${result.reason}`;
    }

    if (permissionDecision === 'allow') {
      const warnNote =
        result.decision === 'warn' && result.reason
          ? `[HookGuard Warning] ${result.reason}`
          : undefined;
      const combinedAdvisory = [warnNote, advisory].filter(Boolean).join('\n\n');
      if (combinedAdvisory) {
        hookSpecificOutput.additionalContext = combinedAdvisory;
      }
    }

    return { hookSpecificOutput };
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

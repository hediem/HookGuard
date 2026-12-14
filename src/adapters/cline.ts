import {
  classifyToolAction,
  extractPayloadSessionTitle,
  extractToolOutputPreview,
  type EvaluationResult,
  type HookAdapter,
  type HookPhase,
  type NormalizedHookEvent,
} from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Adapter for Cline and Roo Code hooks (`PreToolUse` / `PostToolUse`).
 */
export const clineAdapter: HookAdapter = {
  name: 'cline',

  matches(payload: Record<string, unknown>): boolean {
    return (
      typeof payload.taskId === 'string' ||
      isRecord(payload.preToolUse) ||
      isRecord(payload.postToolUse) ||
      payload.agent === 'cline' ||
      payload.agent === 'roo-code'
    );
  },

  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent {
    const hookName = typeof payload.hookName === 'string' ? payload.hookName : '';
    const isPost = hookName === 'PostToolUse' || isRecord(payload.postToolUse);
    const phase: HookPhase = phaseOverride ?? (isPost ? 'post' : 'pre');

    const sessionId =
      (typeof payload.taskId === 'string' && payload.taskId) ||
      (typeof payload.sessionId === 'string' && payload.sessionId) ||
      'cline-default-task';

    const toolPayload = isRecord(payload.preToolUse)
      ? payload.preToolUse
      : isRecord(payload.postToolUse)
        ? payload.postToolUse
        : payload;

    const toolName =
      (typeof toolPayload.toolName === 'string' && toolPayload.toolName) ||
      (typeof toolPayload.tool === 'string' && toolPayload.tool) ||
      'execute_command';

    const params = isRecord(toolPayload.parameters)
      ? toolPayload.parameters
      : isRecord(toolPayload.args)
        ? toolPayload.args
        : {};

    const { actionType, target, contentPreview } = classifyToolAction(toolName, params);

    const workspaceRoots = Array.isArray(payload.workspaceRoots) ? payload.workspaceRoots : [];
    const cwd =
      typeof payload.cwd === 'string' && payload.cwd.length > 0
        ? payload.cwd
        : typeof workspaceRoots[0] === 'string'
          ? workspaceRoots[0]
          : process.cwd();

    const success = toolPayload.success;
    const errorStr = typeof toolPayload.error === 'string' ? toolPayload.error.trim() : '';
    const isError = success === false || errorStr.length > 0;

    return {
      agent: 'cline',
      phase,
      sessionId,
      sessionTitle: extractPayloadSessionTitle(payload, toolPayload),
      toolCallId: typeof toolPayload.toolCallId === 'string' ? toolPayload.toolCallId : undefined,
      toolName,
      actionType,
      target,
      contentPreview,
      outputPreview: extractToolOutputPreview(toolPayload, payload),
      cwd,
      modelName: typeof payload.model === 'string' ? payload.model : undefined,
      rawInputChars: JSON.stringify(params).length,
      rawOutputChars:
        typeof toolPayload.result === 'string' ? toolPayload.result.length : errorStr.length,
      isError,
      errorSummary: isError ? (errorStr || 'tool execution failed').slice(0, 300) : undefined,
      timestamp: Date.now(),
    };
  },

  formatPreToolResponse(result: EvaluationResult, advisory?: string): Record<string, unknown> {
    if (result.decision === 'block') {
      return {
        cancel: true,
        errorMessage: `[HookGuard] ${result.reason ?? 'Tool call blocked by HookGuard.'}`,
      };
    }
    if (result.decision === 'warn') {
      return {
        cancel: false,
        contextModification: `[HookGuard Warning] ${result.reason ?? 'Proceed with caution.'}`,
      };
    }
    if (advisory) {
      return {
        cancel: false,
        contextModification: advisory,
      };
    }
    return { cancel: false };
  },

  formatPostToolResponse(advisory?: string): Record<string, unknown> {
    if (advisory) {
      return {
        cancel: false,
        contextModification: advisory,
      };
    }
    return { cancel: false };
  },
};

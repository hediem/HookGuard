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

export const genericAdapter: HookAdapter = {
  name: 'generic',

  matches(): boolean {
    return true;
  },

  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent {
    const phase: HookPhase =
      phaseOverride ?? (payload.phase === 'post' ? 'post' : 'pre');

    const sessionId =
      typeof payload.sessionId === 'string' && payload.sessionId.length > 0
        ? payload.sessionId
        : typeof payload.session_id === 'string' && payload.session_id.length > 0
          ? payload.session_id
          : 'generic-default-session';

    const toolCallId =
      typeof payload.toolCallId === 'string'
        ? payload.toolCallId
        : typeof payload.id === 'string'
          ? payload.id
          : undefined;

    const toolName =
      typeof payload.toolName === 'string'
        ? payload.toolName
        : typeof payload.tool === 'string'
          ? payload.tool
          : 'shell';

    const args = isRecord(payload.args)
      ? payload.args
      : isRecord(payload.input)
        ? payload.input
        : payload;

    const { actionType, target, contentPreview } = classifyToolAction(toolName, args);

    const cwd =
      typeof payload.cwd === 'string' && payload.cwd.length > 0
        ? payload.cwd
        : process.cwd();

    const errorStr = typeof payload.error === 'string' ? payload.error.trim() : '';
    const isError = payload.isError === true || errorStr.length > 0;

    return {
      agent: 'generic',
      phase,
      sessionId,
      sessionTitle: extractPayloadSessionTitle(payload),
      toolCallId,
      toolName,
      actionType,
      target,
      contentPreview,
      outputPreview: extractToolOutputPreview(payload),
      cwd,
      modelName: typeof payload.model === 'string' ? payload.model : undefined,
      rawInputChars: JSON.stringify(args).length,
      rawOutputChars: typeof payload.output === 'string' ? payload.output.length : errorStr.length,
      isError,
      errorSummary: isError ? (errorStr || 'tool execution failed').slice(0, 300) : undefined,
      timestamp: Date.now(),
    };
  },

  formatPreToolResponse(result: EvaluationResult): Record<string, unknown> {
    return {
      decision: result.decision,
      reason: result.reason,
      matchedRuleId: result.matchedRuleId,
      alerts: result.alerts,
    };
  },

  formatPostToolResponse(): Record<string, unknown> {
    return { ok: true };
  },
};

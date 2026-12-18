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

export const opencodeAdapter: HookAdapter = {
  name: 'opencode',

  matches(payload: Record<string, unknown>): boolean {
    const event = typeof payload.event === 'string' ? payload.event : '';
    return (
      payload.agent === 'opencode' ||
      typeof payload.opencode_session_id === 'string' ||
      event === 'tool.execute.before' ||
      event === 'tool.execute.after'
    );
  },

  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent {
    const event = typeof payload.event === 'string' ? payload.event : '';
    const phase: HookPhase =
      phaseOverride ?? (event === 'tool.execute.after' ? 'post' : 'pre');

    const sessionId =
      (typeof payload.opencode_session_id === 'string' && payload.opencode_session_id) ||
      (typeof payload.sessionID === 'string' && payload.sessionID) ||
      (typeof payload.session_id === 'string' && payload.session_id) ||
      'opencode-default-session';

    const toolCallId =
      typeof payload.callID === 'string'
        ? payload.callID
        : typeof payload.call_id === 'string'
          ? payload.call_id
          : undefined;

    const toolName =
      (typeof payload.tool === 'string' && payload.tool) ||
      (typeof payload.tool_name === 'string' && payload.tool_name) ||
      'bash';

    const args = isRecord(payload.args)
      ? payload.args
      : isRecord(payload.tool_input)
        ? payload.tool_input
        : {};
    const { actionType, target, contentPreview } = classifyToolAction(toolName, args);

    const cwd =
      typeof payload.cwd === 'string' && payload.cwd.length > 0
        ? payload.cwd
        : typeof payload.directory === 'string' && payload.directory.length > 0
          ? payload.directory
          : process.cwd();

    const errorStr = typeof payload.error === 'string' ? payload.error.trim() : '';
    const isError = payload.isError === true || errorStr.length > 0;

    return {
      agent: 'opencode',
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
    return response;
  },

  formatPostToolResponse(): Record<string, unknown> {
    return {};
  },
};

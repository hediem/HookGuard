import {
  classifyToolAction,
  detectSubagentInfo,
  extractPayloadSessionTitle,
  extractToolOutputPreview,
  requiresInteractiveApproval,
  sanitizeSessionTitle,
  type EvaluationResult,
  type HookAdapter,
  type HookPhase,
  type NormalizedHookEvent,
} from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const antigravityAdapter: HookAdapter = {
  name: 'antigravity',

  matches(payload: Record<string, unknown>): boolean {
    return (
      typeof payload.conversationId === 'string' ||
      isRecord(payload.toolCall) ||
      typeof payload.hookEventName === 'string'
    );
  },

  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent {
    const eventName = typeof payload.hookEventName === 'string' ? payload.hookEventName : '';
    const phase: HookPhase =
      phaseOverride ?? (eventName === 'PostToolUse' ? 'post' : 'pre');

    const sessionId =
      typeof payload.conversationId === 'string' && payload.conversationId.length > 0
        ? payload.conversationId
        : 'antigravity-default-session';

    const toolCall = isRecord(payload.toolCall) ? payload.toolCall : {};
    const toolCallId = typeof toolCall.id === 'string' ? toolCall.id : undefined;
    const toolName =
      typeof toolCall.name === 'string' && toolCall.name.length > 0
        ? toolCall.name
        : 'unknown';
    const args = isRecord(toolCall.args) ? toolCall.args : {};

    const { actionType, target, contentPreview } = classifyToolAction(toolName, args);

    const workspacePaths = Array.isArray(payload.workspacePaths)
      ? payload.workspacePaths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    const cwd =
      typeof payload.cwd === 'string' && payload.cwd.length > 0
        ? payload.cwd
        : workspacePaths[0]
          ? workspacePaths[0]
          : process.cwd();

    const modelName =
      typeof payload.modelName === 'string' ? payload.modelName : undefined;
    const transcriptPath =
      typeof payload.transcriptPath === 'string' && payload.transcriptPath.length > 0
        ? payload.transcriptPath
        : undefined;
    const sessionTitle =
      sanitizeSessionTitle(payload.lastUserInput) ?? extractPayloadSessionTitle(payload);
    const subagentInfo = detectSubagentInfo(payload, transcriptPath);

    const rawInputChars = JSON.stringify(args).length;
    const errorStr = typeof payload.error === 'string' ? payload.error.trim() : '';
    const isError = errorStr.length > 0;
    const outputPreview = extractToolOutputPreview(payload, toolCall);
    const rawOutputChars = outputPreview ? outputPreview.length : errorStr.length;

    return {
      agent: 'antigravity',
      phase,
      sessionId,
      sessionTitle,
      isSubagent: subagentInfo.isSubagent || undefined,
      parentSessionId: subagentInfo.parentSessionId,
      toolCallId,
      toolName,
      actionType,
      target,
      contentPreview,
      outputPreview,
      transcriptPath,
      cwd,
      workspacePaths: workspacePaths.length > 0 ? workspacePaths : undefined,
      modelName,
      rawInputChars,
      rawOutputChars,
      isError,
      errorSummary: isError ? errorStr.slice(0, 300) : undefined,
      timestamp: Date.now(),
    };
  },

  formatPreToolResponse(result: EvaluationResult): Record<string, unknown> {
    const interactiveWarn = requiresInteractiveApproval(result);
    const decision =
      result.decision === 'block'
        ? 'deny'
        : interactiveWarn
          ? 'force_ask'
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

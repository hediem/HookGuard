import {
  extractPayloadSessionTitle,
  extractToolOutputPreview,
  pickString,
  requiresInteractiveApproval,
  serializeBounded,
  type ActionType,
  type EvaluationResult,
  type HookAdapter,
  type HookPhase,
  type NormalizedHookEvent,
} from './types.js';

const CURSOR_EVENTS = new Set([
  'beforeShellExecution',
  'afterShellExecution',
  'beforeReadFile',
  'afterFileEdit',
  'beforeMCPExecution',
  'afterMCPExecution',
]);

function inferCursorAction(
  eventName: string,
  payload: Record<string, unknown>,
): { actionType: ActionType; toolName: string; target: string; contentPreview?: string } {
  if (eventName === 'beforeShellExecution' || eventName === 'afterShellExecution') {
    const cmd = typeof payload.command === 'string' ? payload.command.trim() : '';
    return { actionType: 'shell', toolName: 'shell', target: cmd };
  }

  if (eventName === 'beforeReadFile') {
    const filePath =
      (typeof payload.file_path === 'string' && payload.file_path) ||
      (typeof payload.path === 'string' && payload.path) ||
      '';
    return { actionType: 'file_read', toolName: 'read_file', target: filePath.trim() };
  }

  if (eventName === 'afterFileEdit') {
    const filePath =
      (typeof payload.file_path === 'string' && payload.file_path) ||
      (typeof payload.path === 'string' && payload.path) ||
      '';
    return { actionType: 'file_write', toolName: 'edit_file', target: filePath.trim() };
  }

  if (eventName === 'beforeMCPExecution' || eventName === 'afterMCPExecution') {
    const server = pickString(payload, ['server_name', 'serverName', 'server']) ?? 'mcp';
    const mcpTool = pickString(payload, ['tool_name', 'toolName', 'tool']) ?? 'mcp_tool';
    const mcpArgs = payload.tool_input ?? payload.parameters ?? payload.arguments;
    return {
      actionType: 'mcp',
      toolName: `${server}/${mcpTool}`,
      target: `${server}/${mcpTool}`,
      contentPreview: serializeBounded(mcpArgs),
    };
  }

  const toolName =
    typeof payload.tool_name === 'string' ? payload.tool_name : eventName || 'cursor_tool';
  const target =
    (typeof payload.command === 'string' && payload.command) ||
    (typeof payload.file_path === 'string' && payload.file_path) ||
    '';

  return { actionType: 'other', toolName, target: target.trim() };
}

export const cursorAdapter: HookAdapter = {
  name: 'cursor',

  matches(payload: Record<string, unknown>): boolean {
    const eventName = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
    return (
      CURSOR_EVENTS.has(eventName) ||
      typeof payload.conversation_id === 'string' ||
      typeof payload.generation_id === 'string' ||
      Array.isArray(payload.workspace_roots)
    );
  },

  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent {
    const eventName = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : '';
    const isAfterEvent = eventName.startsWith('after');
    const phase: HookPhase = phaseOverride ?? (isAfterEvent ? 'post' : 'pre');

    const sessionId =
      typeof payload.conversation_id === 'string' && payload.conversation_id.length > 0
        ? payload.conversation_id
        : 'cursor-default-session';

    const toolCallId =
      typeof payload.generation_id === 'string' && payload.generation_id.length > 0
        ? payload.generation_id
        : undefined;

    const { actionType, toolName, target, contentPreview } = inferCursorAction(eventName, payload);

    const workspaceRoots = Array.isArray(payload.workspace_roots) ? payload.workspace_roots : [];
    const cwd =
      typeof payload.cwd === 'string' && payload.cwd.length > 0
        ? payload.cwd
        : typeof workspaceRoots[0] === 'string'
          ? workspaceRoots[0]
          : process.cwd();

    const modelName = typeof payload.model === 'string' ? payload.model : undefined;
    const transcriptPath =
      typeof payload.transcript_path === 'string' && payload.transcript_path.length > 0
        ? payload.transcript_path
        : undefined;

    const exitCode =
      typeof payload.exit_code === 'number'
        ? payload.exit_code
        : typeof payload.exitCode === 'number'
          ? payload.exitCode
          : 0;
    const errorStr = typeof payload.error === 'string' ? payload.error.trim() : '';
    const isError = exitCode !== 0 || errorStr.length > 0 || payload.is_error === true;
    const errorSummary = isError
      ? (errorStr || `exit status ${exitCode}`).slice(0, 300)
      : undefined;

    const outputStr =
      typeof payload.output === 'string'
        ? payload.output
        : typeof payload.stdout === 'string'
          ? payload.stdout
          : errorStr;

    return {
      agent: 'cursor',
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
      rawInputChars: JSON.stringify(payload).length,
      rawOutputChars: outputStr.length,
      isError,
      errorSummary,
      timestamp: Date.now(),
    };
  },

  formatPreToolResponse(result: EvaluationResult, advisory?: string): Record<string, unknown> {
    const interactiveWarn = requiresInteractiveApproval(result);
    const permission =
      result.decision === 'block'
        ? 'deny'
        : interactiveWarn
          ? 'ask'
          : 'allow';

    const response: Record<string, unknown> = { permission };
    if (result.reason && permission !== 'allow') {
      const msg = `[HookGuard] ${result.reason}`;
      response.user_message = msg;
      response.agent_message = msg;
    } else if (permission === 'allow') {
      const warnNote =
        result.decision === 'warn' && result.reason
          ? `[HookGuard Warning] ${result.reason}`
          : undefined;
      const combinedAdvisory = [warnNote, advisory].filter(Boolean).join('\n\n');
      if (combinedAdvisory) {
        response.agent_message = combinedAdvisory;
      }
    }
    return response;
  },

  formatPostToolResponse(): Record<string, unknown> {
    return {};
  },
};

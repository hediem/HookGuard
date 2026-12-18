import {
  extractPayloadSessionTitle,
  extractToolOutputPreview,
  extractWriteContent,
  pickString,
  requiresInteractiveApproval,
  serializeBounded,
  type ActionType,
  type EvaluationResult,
  type HookAdapter,
  type HookPhase,
  type NormalizedHookEvent,
} from './types.js';

const WINDSURF_ACTIONS = new Set([
  'pre_run_command',
  'post_run_command',
  'pre_read_code',
  'post_read_code',
  'pre_write_code',
  'post_write_code',
  'pre_mcp_tool_use',
  'post_mcp_tool_use',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const windsurfAdapter: HookAdapter = {
  name: 'windsurf',

  matches(payload: Record<string, unknown>): boolean {
    const action = typeof payload.agent_action_name === 'string' ? payload.agent_action_name : '';
    return (
      WINDSURF_ACTIONS.has(action) ||
      typeof payload.trajectory_id === 'string' ||
      payload.agent === 'windsurf'
    );
  },

  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent {
    const action = typeof payload.agent_action_name === 'string' ? payload.agent_action_name : '';
    const phase: HookPhase =
      phaseOverride ?? (action.startsWith('post_') ? 'post' : 'pre');

    const sessionId =
      (typeof payload.trajectory_id === 'string' && payload.trajectory_id) ||
      (typeof payload.session_id === 'string' && payload.session_id) ||
      'windsurf-default-session';

    const toolCallId =
      typeof payload.execution_id === 'string' ? payload.execution_id : undefined;

    const toolInfo = isRecord(payload.tool_info) ? payload.tool_info : payload;

    let actionType: ActionType = 'other';
    let toolName = action || 'windsurf_tool';
    let target = '';
    let contentPreview: string | undefined;

    if (action === 'pre_run_command' || action === 'post_run_command') {
      actionType = 'shell';
      toolName = 'run_command';
      target =
        (typeof toolInfo.command_line === 'string' && toolInfo.command_line.trim()) ||
        (typeof toolInfo.command === 'string' && toolInfo.command.trim()) ||
        '';
    } else if (action === 'pre_read_code' || action === 'post_read_code') {
      actionType = 'file_read';
      toolName = 'read_code';
      target = typeof toolInfo.file_path === 'string' ? toolInfo.file_path.trim() : '';
    } else if (action === 'pre_write_code' || action === 'post_write_code') {
      actionType = 'file_write';
      toolName = 'write_code';
      target = typeof toolInfo.file_path === 'string' ? toolInfo.file_path.trim() : '';
      contentPreview = extractWriteContent(toolInfo);
    } else if (action === 'pre_mcp_tool_use' || action === 'post_mcp_tool_use') {
      actionType = 'mcp';
      const server = pickString(toolInfo, ['mcp_server_name', 'server_name', 'server']) ?? 'mcp';
      const mcpTool = pickString(toolInfo, ['mcp_tool_name', 'tool_name', 'tool']) ?? 'mcp_tool';
      toolName = `${server}/${mcpTool}`;
      target = `${server}/${mcpTool}`;
      contentPreview = serializeBounded(toolInfo.mcp_tool_arguments ?? toolInfo.arguments ?? toolInfo);
    }

    const cwd =
      (typeof toolInfo.cwd === 'string' && toolInfo.cwd) ||
      (typeof payload.cwd === 'string' && payload.cwd) ||
      process.cwd();

    const exitCode = typeof toolInfo.exit_code === 'number' ? toolInfo.exit_code : 0;
    const errorStr = typeof toolInfo.error === 'string' ? toolInfo.error.trim() : '';
    const isError = exitCode !== 0 || errorStr.length > 0;

    return {
      agent: 'windsurf',
      phase,
      sessionId,
      sessionTitle: extractPayloadSessionTitle(payload, toolInfo),
      toolCallId,
      toolName,
      actionType,
      target,
      contentPreview,
      outputPreview: extractToolOutputPreview(toolInfo, payload),
      cwd,
      modelName: typeof payload.model === 'string' ? payload.model : undefined,
      rawInputChars: JSON.stringify(toolInfo).length,
      rawOutputChars: typeof toolInfo.output === 'string' ? toolInfo.output.length : errorStr.length,
      isError,
      errorSummary: isError ? (errorStr || `exit status ${exitCode}`).slice(0, 300) : undefined,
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

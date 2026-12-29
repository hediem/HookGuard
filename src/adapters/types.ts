export type AgentType =
  | 'claude-code'
  | 'antigravity'
  | 'cursor'
  | 'codex'
  | 'gemini-cli'
  | 'opencode'
  | 'windsurf'
  | 'cline'
  | 'generic';

export type HookPhase = 'pre' | 'post';

export type ActionType = 'shell' | 'file_read' | 'file_write' | 'mcp' | 'other';

export type Decision = 'allow' | 'warn' | 'block';

export interface NormalizedHookEvent {
  agent: AgentType;
  phase: HookPhase;
  sessionId: string;
  sessionTitle?: string;
  sessionTitleAuthoritative?: boolean;
  isSubagent?: boolean;
  parentSessionId?: string;
  toolCallId?: string;
  toolName: string;
  actionType: ActionType;
  target: string;
  contentPreview?: string;
  outputPreview?: string;
  transcriptPath?: string;
  cwd: string;
  workspacePaths?: string[];
  modelName?: string;
  rawInputChars: number;
  rawOutputChars: number;
  isError: boolean;
  errorSummary?: string;
  timestamp: number;
}

export type AlertType =
  | 'security_block'
  | 'security_warn'
  | 'secret_dlp'
  | 'loop_detected'
  | 'file_thrash'
  | 'budget_warn'
  | 'budget_exceeded'
  | 'turn_limit_warn'
  | 'turn_limit_exceeded'
  | 'concurrency_limit'
  | 'bloat_detected'
  | 'token_spike'
  | 'token_misuse'
  | 'workspace_jail'
  | 'daily_budget_warn'
  | 'daily_budget_exceeded'
  | 'project_budget_warn'
  | 'project_budget_exceeded'
  | 'output_secret_leak'
  | 'prompt_injection'
  | 'compact_recommended';

export type AlertSeverity = 'info' | 'warn' | 'critical';

export interface EvaluationAlert {
  type: AlertType;
  severity: AlertSeverity;
  ruleId?: string;
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
}

export interface EvaluationResult {
  decision: Decision;
  reason?: string;
  matchedRuleId?: string;
  alerts: EvaluationAlert[];
  sessionBudgetStatus?: 'ok' | 'warn' | 'exceeded';
  estimatedInputTokens: number;
  estimatedCachedTokens?: number;
  estimatedOutputTokens: number;
  estimatedCostUsd: number;
}

const INTERACTIVE_APPROVAL_ALERT_TYPES = new Set<AlertType>([
  'security_warn',
  'secret_dlp',
  'workspace_jail',
  'concurrency_limit',
]);

/**
 * Returns true only when a `warn` decision represents a security/boundary warning
 * that requires interactive human confirmation (`ask` / `force_ask`), or when
 * `result.alerts` is empty (backward compatibility with synthetic adapter warn tests).
 * Behavioral, token, and budget warnings return false so adapters emit `allow`
 * (injecting advisory context where supported) while SQLite still logs `warn`.
 */
export function requiresInteractiveApproval(result: EvaluationResult): boolean {
  if (result.decision !== 'warn') return false;
  if (result.alerts.length === 0) return true;
  return result.alerts.some((a) => INTERACTIVE_APPROVAL_ALERT_TYPES.has(a.type));
}

export interface HookAdapter {
  readonly name: AgentType;
  matches(payload: Record<string, unknown>): boolean;
  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent;
  formatPreToolResponse(result: EvaluationResult, advisory?: string): Record<string, unknown>;
  formatPostToolResponse(advisory?: string): Record<string, unknown>;
}

const MAX_CONTENT_PREVIEW_CHARS = 262_144;
const MAX_OUTPUT_PREVIEW_CHARS = 65_536;

export function serializeBounded(value: unknown, maxChars = MAX_CONTENT_PREVIEW_CHARS): string | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  if (!raw) return undefined;
  return raw.length > maxChars ? raw.slice(0, maxChars) : raw;
}

export function extractToolOutputPreview(
  ...records: Array<Record<string, unknown> | undefined>
): string | undefined {
  const keys = ['tool_response', 'output', 'stdout', 'result', 'response', 'postToolUse', 'error'];
  for (const rec of records) {
    if (!rec) continue;
    for (const key of keys) {
      if (rec[key] !== undefined && rec[key] !== null && rec[key] !== '') {
        const preview = serializeBounded(rec[key], MAX_OUTPUT_PREVIEW_CHARS);
        if (preview) return preview;
      }
    }
  }
  return undefined;
}

export function extractWriteContent(args: Record<string, unknown>): string | undefined {
  const direct = pickString(args, [
    'content',
    'Content',
    'CodeContent',
    'Replacement',
    'ReplacementContent',
    'new_string',
    'new_str',
    'text',
    'patch',
    'diff',
    'new_source',
  ]);
  if (direct) {
    return direct.length > MAX_CONTENT_PREVIEW_CHARS
      ? direct.slice(0, MAX_CONTENT_PREVIEW_CHARS)
      : direct;
  }

  // Handle MultiEdit / ReplacementChunks arrays
  const chunks = Array.isArray(args.edits)
    ? args.edits
    : Array.isArray(args.ReplacementChunks)
      ? args.ReplacementChunks
      : undefined;
  if (chunks) {
    const parts: string[] = [];
    for (const chunk of chunks) {
      if (typeof chunk === 'object' && chunk !== null && !Array.isArray(chunk)) {
        const str = pickString(chunk as Record<string, unknown>, [
          'new_string',
          'ReplacementContent',
          'Replacement',
          'content',
          'text',
        ]);
        if (str) parts.push(str);
      }
    }
    if (parts.length > 0) {
      const joined = parts.join('\n');
      return joined.length > MAX_CONTENT_PREVIEW_CHARS
        ? joined.slice(0, MAX_CONTENT_PREVIEW_CHARS)
        : joined;
    }
  }

  return undefined;
}

const EXPLICIT_BOOKKEEPING_META_TOOLS = new Set([
  'updatefocus',
  'updatesteps',
  'updateplan',
  'todowrite',
  'todoread',
  'taskcreate',
  'taskupdate',
  'tasklist',
  'taskget',
  'askquestion',
  'askuserquestion',
  'askfollowupquestion',
  'enterplanmode',
  'exitplanmode',
  'planmoderespond',
  'switchmode',
  'attemptcompletion',
  'managetask',
  'managesubagents',
  'sendmessage',
  'think',
]);

export function isExplicitMetaToolName(toolName?: string): boolean {
  if (!toolName) return false;
  const normalized = toolName.trim().toLowerCase().replace(/[-_\s]/g, '');
  return EXPLICIT_BOOKKEEPING_META_TOOLS.has(normalized);
}

export function isBookkeepingOrMetaTool(
  toolName?: string,
  actionType?: ActionType | string,
  target?: string,
): boolean {
  if (isExplicitMetaToolName(toolName)) {
    return true;
  }
  // Pure internal/UI tools with actionType === 'other' and no operational target (no URL/query/path/cmd)
  if (actionType === 'other' && !(target ?? '').trim()) {
    return true;
  }
  return false;
}

export function classifyToolAction(toolName: string, args: Record<string, unknown>): {
  actionType: ActionType;
  target: string;
  contentPreview?: string;
} {
  if (isExplicitMetaToolName(toolName)) {
    return { actionType: 'other', target: '' };
  }

  const lower = toolName.toLowerCase();

  // MCP tool invocations across Claude Code, Antigravity, Codex, Cline, Gemini CLI, OpenCode
  if (lower === 'call_mcp_tool' || lower === 'use_mcp_tool') {
    const server = pickString(args, ['ServerName', 'server_name', 'server']) ?? 'mcp';
    const mcpTool = pickString(args, ['ToolName', 'tool_name', 'tool']) ?? toolName;
    const mcpArgs = args.Arguments ?? args.arguments ?? args.parameters ?? args;
    return {
      actionType: 'mcp',
      target: `${server.trim()}/${mcpTool.trim()}`,
      contentPreview: serializeBounded(mcpArgs),
    };
  }
  if (lower === 'read_resource' || lower === 'list_resources') {
    const server = pickString(args, ['ServerName', 'server_name', 'server']) ?? 'mcp';
    return {
      actionType: 'mcp',
      target: `${server.trim()}/${toolName.trim()}`,
      contentPreview: serializeBounded(args),
    };
  }
  if (lower.startsWith('mcp__')) {
    const parts = toolName.slice(5).split('__');
    const server = parts[0] || 'mcp';
    const mcpTool = parts.slice(1).join('__') || toolName;
    return {
      actionType: 'mcp',
      target: `${server}/${mcpTool}`,
      contentPreview: serializeBounded(args),
    };
  }
  if (lower.startsWith('mcp_') && toolName.split('_').length >= 3) {
    const parts = toolName.slice(4).split('_');
    const server = parts[0] || 'mcp';
    const mcpTool = parts.slice(1).join('_') || toolName;
    return {
      actionType: 'mcp',
      target: `${server}/${mcpTool}`,
      contentPreview: serializeBounded(args),
    };
  }

  // Shell / terminal execution tools
  if (
    lower === 'bash' ||
    lower === 'run_command' ||
    lower === 'shell' ||
    lower === 'execute_command' ||
    lower === 'terminal' ||
    lower.includes('command') ||
    lower.includes('exec')
  ) {
    const cmd =
      pickString(args, ['command', 'CommandLine', 'cmd', 'script', 'commandLine']) ??
      JSON.stringify(args);
    return { actionType: 'shell', target: cmd.trim() };
  }

  // File write / edit tools
  if (
    lower === 'edit' ||
    lower === 'multiedit' ||
    lower === 'write' ||
    lower === 'write_file' ||
    lower === 'edit_file' ||
    lower === 'replace_file_content' ||
    lower === 'multi_replace_file_content' ||
    lower === 'write_to_file' ||
    lower === 'notebookedit' ||
    lower.includes('write') ||
    lower.includes('edit') ||
    lower.includes('patch')
  ) {
    const filePath =
      pickString(args, [
        'file_path',
        'path',
        'Path',
        'TargetFile',
        'target_file',
        'notebook_path',
        'filePath',
      ]) ?? '';
    return {
      actionType: 'file_write',
      target: filePath.trim(),
      contentPreview: extractWriteContent(args),
    };
  }

  // File read / search tools (exclude browser/webview UI tools whose name contains "view")
  const isBrowserUiTool =
    lower.includes('webview') ||
    lower.includes('browser') ||
    lower.includes('playwright') ||
    lower.includes('devtools');

  if (
    !isBrowserUiTool &&
    (lower === 'read' ||
      lower === 'read_file' ||
      lower === 'view_file' ||
      lower === 'grep' ||
      lower === 'glob' ||
      lower === 'find_by_name' ||
      lower === 'grep_search' ||
      lower.includes('read') ||
      lower.includes('view'))
  ) {
    const filePath =
      pickString(args, [
        'file_path',
        'path',
        'Path',
        'AbsolutePath',
        'absolute_path',
        'SearchPath',
        'filePath',
      ]) ?? '';
    return { actionType: 'file_read', target: filePath.trim() };
  }

  const fallback =
    pickString(args, ['command', 'CommandLine', 'file_path', 'path', 'Path', 'url', 'query']) ??
    '';
  return { actionType: 'other', target: fallback.trim() };
}

export function pickString(
  obj: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.length > 0) {
      return val;
    }
  }
  return undefined;
}

const MAX_SESSION_TITLE_CHARS = 70;

/**
 * Cleans a raw prompt or conversation title into a single-line human-readable label
 * (stripping wrapper XML tags like `<USER_REQUEST>`, collapsing whitespace, and capping at ~70 chars).
 */
export function sanitizeSessionTitle(
  raw: unknown,
  maxChars = MAX_SESSION_TITLE_CHARS,
): string | undefined {
  if (typeof raw !== 'string') return undefined;

  let text = raw;
  const userReqMatch = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(text);
  if (userReqMatch?.[1]) {
    text = userReqMatch[1];
  }

  // Strip common IDE/system metadata wrapper blocks, ANSI escape sequences, and ASCII control chars
  text = text
    .replace(/<(?:system-reminder|ide_opened_file|ide_selection|ADDITIONAL_METADATA|CONTEXT_SUMMARY|environment_context)>[\s\S]*?<\/(?:system-reminder|ide_opened_file|ide_selection|ADDITIONAL_METADATA|CONTEXT_SUMMARY|environment_context)>/gi, ' ')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return undefined;

  const codePoints = Array.from(text);
  if (codePoints.length <= maxChars) {
    return text;
  }
  return `${codePoints.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

const PAYLOAD_TITLE_KEYS = [
  'lastUserInput',
  'last_user_input',
  'sessionTitle',
  'session_title',
  'conversationTitle',
  'conversation_title',
  'chatTitle',
  'chat_title',
  'taskTitle',
  'task_title',
  'title',
  'summary',
  'userPrompt',
  'user_prompt',
  'prompt',
  'userMessage',
  'user_message',
  'task',
];

export function extractPayloadSessionTitle(
  ...records: Array<Record<string, unknown> | undefined>
): string | undefined {
  for (const rec of records) {
    if (!rec) continue;
    const raw = pickString(rec, PAYLOAD_TITLE_KEYS);
    const cleaned = sanitizeSessionTitle(raw);
    if (cleaned) return cleaned;
  }
  return undefined;
}

export function detectSubagentInfo(
  payload?: Record<string, unknown>,
  transcriptPath?: string,
): { isSubagent: boolean; parentSessionId?: string } {
  let parentSessionId: string | undefined;
  let isSubagent = false;

  if (payload) {
    const parentCandidate = pickString(payload, [
      'parentConversationId',
      'parent_conversation_id',
      'parentSessionId',
      'parent_session_id',
    ]);
    if (parentCandidate && parentCandidate.trim()) {
      parentSessionId = parentCandidate.trim();
      isSubagent = true;
    }

    const rootConvId =
      typeof payload.rootConversationId === 'string' ? payload.rootConversationId.trim() : '';
    const convId =
      typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
    if (rootConvId && convId && rootConvId !== convId) {
      parentSessionId = parentSessionId ?? rootConvId;
      isSubagent = true;
    }

    if (payload.isSubagent === true || payload.is_subagent === true) {
      isSubagent = true;
    }

    const depth =
      typeof payload.nestingDepth === 'number'
        ? payload.nestingDepth
        : typeof payload.nesting_depth === 'number'
          ? payload.nesting_depth
          : 0;
    if (Number.isFinite(depth) && depth > 0) {
      isSubagent = true;
    }

    // Claude Code subagent hooks include `agent_id` / `subagent_type` alongside parent `session_id`
    if (
      (typeof payload.agent_id === 'string' && payload.agent_id.trim().length > 0) ||
      payload.hook_event_name === 'SubagentStop' ||
      payload.hook_event_name === 'SubagentStart'
    ) {
      isSubagent = true;
    }
  }

  if (transcriptPath) {
    const normalized = transcriptPath.replace(/\\/g, '/');
    if (/\/subagents\/[^/]+\.jsonl$/i.test(normalized)) {
      isSubagent = true;
    }
  }

  return { isSubagent, parentSessionId };
}

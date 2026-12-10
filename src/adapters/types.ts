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

export type ActionType = 'shell' | 'file_read' | 'file_write' | 'other';

export type Decision = 'allow' | 'warn' | 'block';

export interface NormalizedHookEvent {
  agent: AgentType;
  phase: HookPhase;
  sessionId: string;
  sessionTitle?: string;
  toolCallId?: string;
  toolName: string;
  actionType: ActionType;
  target: string;
  contentPreview?: string;
  transcriptPath?: string;
  cwd: string;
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
  | 'token_misuse';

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
  estimatedInputTokens: number;
  estimatedCachedTokens?: number;
  estimatedOutputTokens: number;
  estimatedCostUsd: number;
}

export interface HookAdapter {
  readonly name: AgentType;
  matches(payload: Record<string, unknown>): boolean;
  parse(payload: Record<string, unknown>, phaseOverride?: HookPhase): NormalizedHookEvent;
  formatPreToolResponse(result: EvaluationResult): Record<string, unknown>;
  formatPostToolResponse(): Record<string, unknown>;
}

const MAX_CONTENT_PREVIEW_CHARS = 262_144;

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

  // Strip common IDE/system metadata wrapper blocks if present
  text = text
    .replace(/<(?:system-reminder|ide_opened_file|ide_selection|ADDITIONAL_METADATA|CONTEXT_SUMMARY|environment_context)>[\s\S]*?<\/(?:system-reminder|ide_opened_file|ide_selection|ADDITIONAL_METADATA|CONTEXT_SUMMARY|environment_context)>/gi, ' ')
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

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

export function classifyToolAction(toolName: string, args: Record<string, unknown>): {
  actionType: ActionType;
  target: string;
  contentPreview?: string;
} {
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

  // File read / search tools
  if (
    lower === 'read' ||
    lower === 'read_file' ||
    lower === 'view_file' ||
    lower === 'grep' ||
    lower === 'glob' ||
    lower === 'find_by_name' ||
    lower === 'grep_search' ||
    lower.includes('read') ||
    lower.includes('view')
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

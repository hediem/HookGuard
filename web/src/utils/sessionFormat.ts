export interface SessionDisplayInput {
  id: string;
  title?: string | null;
  workspace_path: string;
  project_id?: string | null;
}

const GLOBAL_AGENT_CONFIG_PATH_RE =
  /^(?:~|[a-z]:\/users\/[^/]+|\/users\/[^/]+|\/home\/[^/]+|\/root)\/(?:\.gemini(?:\/(?:config|antigravity))?|\.claude|\.codex|\.cursor|\.hookguard|\.opencode|\.config\/opencode|\.windsurf|\.codeium\/windsurf|\.cline)$/i;

const ANTIGRAVITY_BRAIN_SUBPATH_RE =
  /(?:^|\/)\.gemini\/antigravity\/brain\/[a-zA-Z0-9_-]{8,128}(?:\/|$)/i;

export function isGlobalAgentConfigPath(pathOrProjectId?: string | null): boolean {
  const cleaned = (pathOrProjectId ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cleaned) return false;
  return GLOBAL_AGENT_CONFIG_PATH_RE.test(cleaned) || ANTIGRAVITY_BRAIN_SUBPATH_RE.test(cleaned);
}

export function getProjectBadgeName(workspacePath?: string | null): string {
  const cleaned = (workspacePath ?? '').trim().replace(/[\\/]+$/, '');
  if (!cleaned) return 'workspace';
  if (isGlobalAgentConfigPath(cleaned)) return '(global)';
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

export function getShortSessionId(sessionId: string): string {
  return sessionId.length > 8 ? sessionId.slice(0, 8) : sessionId;
}

export function getSessionDisplayTitle(session: SessionDisplayInput): string {
  const customTitle = session.title?.trim();
  if (customTitle) {
    return customTitle;
  }
  const project = getProjectBadgeName(session.project_id ?? session.workspace_path);
  const shortId = getShortSessionId(session.id);
  return project && project !== 'workspace' ? `${project} · ${shortId}` : shortId;
}

export function getSessionTooltip(session: SessionDisplayInput): string {
  const lines: string[] = [];
  if (session.title?.trim()) {
    lines.push(session.title.trim());
  }
  lines.push(`Session ID: ${session.id}`);
  if (session.workspace_path) {
    lines.push(`Workspace: ${session.workspace_path}`);
  }
  return lines.join('\n');
}

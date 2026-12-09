export interface SessionDisplayInput {
  id: string;
  title?: string | null;
  workspace_path: string;
}

export function getProjectBadgeName(workspacePath?: string | null): string {
  const cleaned = (workspacePath ?? '').trim().replace(/[\\/]+$/, '');
  if (!cleaned) return 'workspace';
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
  const project = getProjectBadgeName(session.workspace_path);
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

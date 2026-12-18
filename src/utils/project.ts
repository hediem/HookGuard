import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function normalizeWindowsDriveLetter(p: string): string {
  return /^[a-z]:[\\/]/.test(p) ? `${p[0].toUpperCase()}${p.slice(1)}` : p;
}

function normalizeDriveLetter(p: string): string {
  return normalizeWindowsDriveLetter(p);
}

function normalizePath(p: string): string {
  return normalizeDriveLetter(path.resolve(p).replace(/\\/g, '/'));
}

/**
 * Resolves a canonical project identifier for a workspace directory in <1ms
 * without spawning git subprocesses.
 *
 * When `cwd` is a Git worktree (where `.git` is a file containing
 * `gitdir: /path/to/repo/.git/worktrees/<lane>`), this resolves back to the
 * shared repository root `/path/to/repo` so all parallel lanes roll up together.
 */
export function resolveProjectId(cwd: string): string {
  if (!cwd) return 'unknown';

  // On POSIX (Linux/macOS/WSL), Windows drive-letter or UNC paths are not treated
  // as absolute by path.resolve() and would otherwise resolve inside process.cwd().
  if (process.platform !== 'win32' && (/^[a-zA-Z]:[\\/]/.test(cwd) || cwd.startsWith('\\\\'))) {
    return normalizeDriveLetter(cwd.replace(/\\/g, '/').replace(/(?<!:)\/+$/, ''));
  }

  let current: string;
  try {
    current = path.resolve(cwd);
  } catch {
    return cwd.replace(/\\/g, '/');
  }

  let dir = current;
  for (let depth = 0; depth < 12; depth++) {
    const gitPath = path.join(dir, '.git');
    try {
      const stat = fs.statSync(gitPath);
      if (stat.isDirectory()) {
        return normalizePath(dir);
      }
      if (stat.isFile()) {
        const content = fs.readFileSync(gitPath, 'utf8').trim();
        const match = /^gitdir:\s*(.+)$/im.exec(content);
        if (match) {
          const rawGitDir = match[1].trim();
          const resolvedGitDir = path.isAbsolute(rawGitDir)
            ? rawGitDir
            : path.resolve(dir, rawGitDir);
          const normalizedGitDir = normalizePath(resolvedGitDir);

          // Worktree gitdir format: <repo>/.git/worktrees/<name>
          const worktreesIdx = normalizedGitDir.lastIndexOf('/.git/worktrees/');
          if (worktreesIdx !== -1) {
            return normalizedGitDir.slice(0, worktreesIdx);
          }

          // Submodule or custom gitdir: strip trailing /.git if present
          if (normalizedGitDir.endsWith('/.git')) {
            return normalizedGitDir.slice(0, -5);
          }
          return normalizedGitDir;
        }
        return normalizePath(dir);
      }
    } catch {
      // .git does not exist at this level; walk up
    }

    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return normalizePath(current);
}

const GLOBAL_AGENT_CONFIG_REL_PATHS = new Set([
  '.gemini',
  '.gemini/config',
  '.gemini/antigravity',
  '.claude',
  '.codex',
  '.cursor',
  '.hookguard',
  '.opencode',
  '.config/opencode',
  '.windsurf',
  '.codeium/windsurf',
  '.cline',
]);

const PORTABLE_GLOBAL_AGENT_CONFIG_RE =
  /^(?:~|[a-z]:\/users\/[^/]+|\/users\/[^/]+|\/home\/[^/]+|\/root)\/(?:\.gemini(?:\/(?:config|antigravity))?|\.claude|\.codex|\.cursor|\.hookguard|\.opencode|\.config\/opencode|\.windsurf|\.codeium\/windsurf|\.cline)$/i;

const ANTIGRAVITY_BRAIN_SUBPATH_RE =
  /(?:^|\/)\.gemini\/antigravity\/brain\/([a-zA-Z0-9_-]{8,128})(?:\/|$)/i;

/**
 * Returns true if `dirPath` is one of the default global agent configuration/runtime
 * directories (`~/.gemini/config`, `~/.gemini`, `~/.claude`, `~/.codex`, `~/.cursor`, etc.)
 * or an ephemeral Antigravity brain scratch/log directory when no workspace is open.
 */
export function isDefaultAgentConfigDir(
  dirPath?: string | null,
  homeDir: string = os.homedir(),
): boolean {
  const cleaned = (dirPath ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cleaned) return false;

  if (PORTABLE_GLOBAL_AGENT_CONFIG_RE.test(cleaned)) {
    return true;
  }
  if (ANTIGRAVITY_BRAIN_SUBPATH_RE.test(cleaned)) {
    return true;
  }

  const cleanHome = homeDir.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (cleanHome) {
    const lowerPath = cleaned.toLowerCase();
    const lowerHome = cleanHome.toLowerCase();
    if (lowerPath.startsWith(`${lowerHome}/`)) {
      const rel = lowerPath.slice(lowerHome.length + 1);
      if (GLOBAL_AGENT_CONFIG_REL_PATHS.has(rel)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Returns true if `dirPath` is `$HOME` itself or a default global agent config/brain directory
 * (must never be treated as an allowed project root in `workspace_jail`).
 */
export function isGlobalAgentConfigOrHomePath(
  dirPath?: string | null,
  homeDir: string = os.homedir(),
): boolean {
  const cleaned = (dirPath ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cleaned) return true;
  if (cleaned === '~') return true;
  if (/^(?:[a-z]:\/users\/[^/]+|\/users\/[^/]+|\/home\/[^/]+|\/root)$/i.test(cleaned)) {
    return true;
  }

  const cleanHome = homeDir.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (cleanHome && cleaned.toLowerCase() === cleanHome.toLowerCase()) {
    return true;
  }

  return isDefaultAgentConfigDir(cleaned, homeDir);
}

/**
 * Extracts `<parentConversationId>` when `cwd` is inside `~/.gemini/antigravity/brain/<id>/...`.
 */
export function extractAntigravityBrainSessionId(dirPath?: string | null): string | undefined {
  if (!dirPath) return undefined;
  const normalized = dirPath.replace(/\\/g, '/');
  const match = ANTIGRAVITY_BRAIN_SUBPATH_RE.exec(normalized);
  return match?.[1];
}

export function formatProjectDisplayName(projectIdOrPath?: string | null): string {
  const cleaned = (projectIdOrPath ?? '').trim().replace(/[\\/]+$/, '');
  if (!cleaned) return 'workspace';
  if (isDefaultAgentConfigDir(cleaned)) return '(global)';
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

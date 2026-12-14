import fs from 'node:fs';
import path from 'node:path';

function normalizeDriveLetter(p: string): string {
  return /^[a-z]:\//.test(p) ? `${p[0].toUpperCase()}${p.slice(1)}` : p;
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

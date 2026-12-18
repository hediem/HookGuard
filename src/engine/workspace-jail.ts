import os from 'node:os';
import path from 'node:path';
import type { EvaluationAlert, NormalizedHookEvent } from '../adapters/types.js';
import type { WorkspaceJailConfig } from '../config/schema.js';
import { resolveProjectId } from '../utils/project.js';
import {
  getCandidateFilePaths,
  resolveCanonicalPath,
  UNRESOLVED_SYMLINK_SENTINEL,
} from './rules.js';

export interface WorkspaceJailCheckResult {
  triggered: boolean;
  decision?: 'block' | 'warn';
  reason?: string;
  alert?: EvaluationAlert;
}

function normRoot(dirPath: string): string {
  const expanded =
    dirPath === '~'
      ? os.homedir()
      : dirPath.startsWith('~/') || dirPath.startsWith('~\\')
        ? path.join(os.homedir(), dirPath.slice(2))
        : dirPath;
  const resolved = resolveCanonicalPath(expanded) ?? path.resolve(expanded);
  const clean = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? clean.toLowerCase() : clean;
}

function normCandidate(filePath: string): string {
  const clean = filePath.replace(/\\/g, '/');
  return process.platform === 'win32' ? clean.toLowerCase() : clean;
}

function isWithinRoot(candidateNorm: string, rootNorm: string): boolean {
  if (!rootNorm) return false;
  return candidateNorm === rootNorm || candidateNorm.startsWith(`${rootNorm}/`);
}

/**
 * Enforces optional Workspace Jail boundaries on file_read and file_write actions.
 * Evaluates all canonical/symlink candidate paths so an in-repo symlink pointing
 * outside the repository (`./escape -> /etc/passwd`) cannot escape the workspace.
 */
export function evaluateWorkspaceJail(
  event: NormalizedHookEvent,
  config: WorkspaceJailConfig,
  sessionWorkspacePaths?: string[],
): WorkspaceJailCheckResult {
  if (!config.enabled || !event.target) {
    return { triggered: false };
  }
  if (event.actionType !== 'file_read' && event.actionType !== 'file_write') {
    return { triggered: false };
  }
  if (event.actionType === 'file_read' && config.allow_reads_outside) {
    return { triggered: false };
  }

  const allowedRoots = new Set<string>();
  allowedRoots.add(normRoot(event.cwd));

  if (event.workspacePaths) {
    for (const wp of event.workspacePaths) {
      if (wp && wp.trim()) {
        allowedRoots.add(normRoot(wp));
      }
    }
  }

  const projectRoot = resolveProjectId(event.cwd);
  if (projectRoot && projectRoot !== 'unknown') {
    allowedRoots.add(normRoot(projectRoot));
  }

  if (sessionWorkspacePaths) {
    for (const swp of sessionWorkspacePaths) {
      if (swp && swp.trim()) {
        allowedRoots.add(normRoot(swp));
        const resolvedSwp = resolveProjectId(swp);
        if (resolvedSwp && resolvedSwp !== 'unknown') {
          allowedRoots.add(normRoot(resolvedSwp));
        }
      }
    }
  }

  if (config.allow_agent_dirs) {
    const home = os.homedir();
    allowedRoots.add(normRoot(os.tmpdir()));
    for (const rel of [
      '.gemini',
      '.claude',
      '.codex',
      '.cursor',
      '.config/opencode',
      '.codeium/windsurf',
      '.cline',
    ]) {
      allowedRoots.add(normRoot(path.join(home, rel)));
    }
  }

  for (const extra of config.allowed_paths) {
    allowedRoots.add(normRoot(extra));
  }

  const roots = Array.from(allowedRoots);
  const rawCandidates = getCandidateFilePaths(event.target, event.cwd);
  // Only check resolved absolute paths (skip raw relative shorthand like "src/app.ts" which also resolves to "<cwd>/src/app.ts")
  const absCandidates = rawCandidates.filter(
    (c) => c === UNRESOLVED_SYMLINK_SENTINEL || path.isAbsolute(c) || /^[a-zA-Z]:\//.test(c),
  );
  const toCheck = absCandidates.length > 0 ? absCandidates : [normRoot(path.resolve(event.cwd, event.target))];

  for (const cand of toCheck) {
    if (cand === UNRESOLVED_SYMLINK_SENTINEL) {
      continue; // Handled fail-closed by evaluateSecurityRules
    }
    const normalized = normCandidate(cand);
    const insideAny = roots.some((root) => isWithinRoot(normalized, root));
    if (!insideAny) {
      const verb = config.action === 'block' ? 'blocked' : 'flagged';
      const reason = `Workspace jail ${verb} ${event.actionType} outside allowed workspace roots: "${event.target}" (resolved: "${cand}").`;
      return {
        triggered: true,
        decision: config.action,
        reason,
        alert: {
          type: 'workspace_jail',
          severity: config.action === 'block' ? 'critical' : 'warn',
          ruleId: 'workspace-jail-boundary',
          title: 'File access outside workspace boundary',
          message: reason,
          metadata: {
            actionType: event.actionType,
            target: event.target,
            resolvedPath: cand,
            cwd: event.cwd,
          },
        },
      };
    }
  }

  return { triggered: false };
}

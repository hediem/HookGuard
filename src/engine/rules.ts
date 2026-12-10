import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ActionType, NormalizedHookEvent } from '../adapters/types.js';
import type { RuleConfig, RuleTarget } from '../config/schema.js';

export interface RuleMatchResult {
  matched: boolean;
  rule?: RuleConfig;
}

function normalizePathForMatch(value: string): string {
  return value.replace(/\\/g, '/');
}

function expandHomePath(filePath: string): string {
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export const UNRESOLVED_SYMLINK_SENTINEL = '/__hookguard_unresolved_symlink__';
const MAX_SYMLINK_HOPS = 8;

const UNRESOLVED_SYMLINK_RULE: RuleConfig = {
  id: 'unresolved-symlink-guard',
  description: 'Fail-closed guard when a symlink target cannot be resolved due to cycles or permissions',
  enabled: true,
  target: 'any',
  match: {
    prefix: UNRESOLVED_SYMLINK_SENTINEL,
    case_sensitive: true,
  },
  action: 'block',
  message: 'Blocked file access through an unresolvable or cyclic symlink (fail-closed protection).',
};

function stripWindowsDevicePrefix(p: string): string {
  return p.replace(/^\\\\\?\\/, '');
}

/**
 * Resolves a file path (including dangling multi-hop symlinks) to all discovered
 * target paths and its final canonical realpath.
 * If a symlink cannot be resolved due to cycles (ELOOP) or permission errors (EACCES/EPERM),
 * emits `UNRESOLVED_SYMLINK_SENTINEL` so allow rules cannot short-circuit and evaluation fails closed.
 */
function resolveSymlinkChainAndCanonicalPaths(targetPath: string, cwd?: string): string[] {
  if (!targetPath) return [];

  const expanded = expandHomePath(targetPath.trim());
  let currentTarget: string;
  try {
    currentTarget = path.isAbsolute(expanded)
      ? path.normalize(expanded)
      : path.resolve(cwd || process.cwd(), expanded);
  } catch {
    return [];
  }

  const discovered: string[] = [];
  const visited = new Set<string>();

  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop++) {
    const normalizedCurrent = normalizePathForMatch(currentTarget);
    if (visited.has(normalizedCurrent)) {
      discovered.push(UNRESOLVED_SYMLINK_SENTINEL);
      return discovered;
    }
    visited.add(normalizedCurrent);

    try {
      const real = stripWindowsDevicePrefix(fs.realpathSync(currentTarget));
      discovered.push(real);
      return discovered;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ELOOP') {
        discovered.push(UNRESOLVED_SYMLINK_SENTINEL);
        return discovered;
      }

      // Walk from currentTarget up to ancestors to inspect dangling/restricted symlinks
      // or resolve the nearest existing parent directory.
      const missingSegments: string[] = [];
      let cursor = currentTarget;
      let followedSymlink = false;

      for (let depth = 0; depth < 32; depth++) {
        try {
          const stat = fs.lstatSync(cursor);
          if (stat.isSymbolicLink()) {
            try {
              const rawLink = stripWindowsDevicePrefix(fs.readlinkSync(cursor));
              const resolvedLinkBase = path.isAbsolute(rawLink)
                ? path.normalize(rawLink)
                : path.resolve(path.dirname(cursor), rawLink);
              currentTarget =
                missingSegments.length > 0
                  ? path.join(resolvedLinkBase, ...missingSegments)
                  : resolvedLinkBase;
              discovered.push(currentTarget);
              followedSymlink = true;
              break;
            } catch {
              // Confirmed symlink whose target cannot be read -> fail closed
              discovered.push(UNRESOLVED_SYMLINK_SENTINEL);
              return discovered;
            }
          }
        } catch (lstatErr) {
          const lstatCode = (lstatErr as NodeJS.ErrnoException)?.code;
          if (lstatCode === 'ELOOP' || lstatCode === 'EACCES' || lstatCode === 'EPERM') {
            discovered.push(UNRESOLVED_SYMLINK_SENTINEL);
            return discovered;
          }
        }

        if (depth > 0) {
          try {
            const resolvedParent = stripWindowsDevicePrefix(fs.realpathSync(cursor));
            discovered.push(path.join(resolvedParent, ...missingSegments));
            return discovered;
          } catch (parentErr) {
            const parentCode = (parentErr as NodeJS.ErrnoException)?.code;
            if (parentCode === 'ELOOP') {
              discovered.push(UNRESOLVED_SYMLINK_SENTINEL);
              return discovered;
            }
          }
        }

        const parent = path.dirname(cursor);
        if (parent === cursor) {
          return discovered;
        }
        missingSegments.unshift(path.basename(cursor));
        cursor = parent;
      }

      if (!followedSymlink) {
        if (code === 'EACCES' || code === 'EPERM') {
          discovered.push(UNRESOLVED_SYMLINK_SENTINEL);
        }
        return discovered;
      }
    }
  }

  // Exceeded MAX_SYMLINK_HOPS -> cyclic or excessively deep symlink chain; fail closed
  discovered.push(UNRESOLVED_SYMLINK_SENTINEL);
  return discovered;
}

/**
 * Resolves a file path to its canonical realpath using `fs.realpathSync` (and `readlinkSync`
 * fallback for dangling symlinks). Returns `undefined` when resolution fails or hits a cycle.
 */
export function resolveCanonicalPath(targetPath: string, cwd?: string): string | undefined {
  const resolved = resolveSymlinkChainAndCanonicalPaths(targetPath, cwd);
  if (resolved.length === 0) return undefined;
  const last = resolved[resolved.length - 1];
  if (last === UNRESOLVED_SYMLINK_SENTINEL) return undefined;
  return last;
}

export function getCandidateFilePaths(targetPath: string, cwd?: string): string[] {
  const candidates = new Set<string>();
  const trimmed = targetPath.trim();
  if (!trimmed) return [];

  candidates.add(normalizePathForMatch(trimmed));

  const expanded = expandHomePath(trimmed);
  if (expanded !== trimmed) {
    candidates.add(normalizePathForMatch(expanded));
  }

  for (const resolved of resolveSymlinkChainAndCanonicalPaths(trimmed, cwd)) {
    candidates.add(normalizePathForMatch(resolved));
  }

  return Array.from(candidates);
}

export function globToRegExp(glob: string, caseSensitive: boolean): RegExp {
  const normalized = normalizePathForMatch(glob);
  let regexStr = '^';
  let i = 0;

  while (i < normalized.length) {
    const char = normalized[i];

    if (char === '*') {
      if (normalized[i + 1] === '*') {
        // Handle **/ or **
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
        } else {
          regexStr += '.*';
          i += 2;
        }
      } else {
        regexStr += '[^/]*';
        i += 1;
      }
    } else if (char === '?') {
      regexStr += '[^/]';
      i += 1;
    } else if ('\\^$.|+()[]{}'.includes(char)) {
      regexStr += '\\' + char;
      i += 1;
    } else {
      regexStr += char;
      i += 1;
    }
  }

  regexStr += '$';
  return new RegExp(regexStr, caseSensitive ? '' : 'i');
}

function targetMatchesAction(ruleTarget: RuleTarget, actionType: ActionType): boolean {
  if (ruleTarget === 'any') return true;
  if (ruleTarget === 'command') return actionType === 'shell';
  if (ruleTarget === 'file_read') return actionType === 'file_read';
  if (ruleTarget === 'file_write') return actionType === 'file_write';
  if (ruleTarget === 'mcp') return actionType === 'mcp';
  return false;
}

function matchesSingleTarget(targetValue: string, rule: RuleConfig): boolean {
  const { regex, prefix, glob, case_sensitive: caseSensitive } = rule.match;

  if (regex) {
    try {
      const re = new RegExp(regex, caseSensitive ? '' : 'i');
      if (re.test(targetValue)) return true;
    } catch {
      // Invalid regex should not crash the hook
      return false;
    }
  }

  if (prefix) {
    const prefixes = Array.isArray(prefix) ? prefix : [prefix];
    const candidate = caseSensitive ? targetValue.trim() : targetValue.trim().toLowerCase();
    for (const p of prefixes) {
      const needle = caseSensitive ? p.trim() : p.trim().toLowerCase();
      if (candidate.startsWith(needle)) return true;
    }
  }

  if (glob) {
    const globs = Array.isArray(glob) ? glob : [glob];
    const basename = targetValue.split('/').pop() ?? targetValue;
    for (const pattern of globs) {
      const re = globToRegExp(pattern, caseSensitive);
      if (re.test(targetValue) || re.test(basename)) {
        return true;
      }
    }
  }

  return false;
}

function matchesArgsRegex(event: NormalizedHookEvent, rule: RuleConfig): boolean {
  if (!rule.match.args_regex) return true;
  const payloadText = event.contentPreview ?? '';
  if (!payloadText) return false;
  try {
    const re = new RegExp(rule.match.args_regex, rule.match.case_sensitive ? '' : 'i');
    return re.test(payloadText);
  } catch {
    return false;
  }
}

export function matchesRule(
  event: NormalizedHookEvent,
  rule: RuleConfig,
  precomputedFileCandidates?: string[],
): boolean {
  if (!rule.enabled) return false;
  if (!targetMatchesAction(rule.target, event.actionType)) return false;
  if (!matchesArgsRegex(event, rule)) return false;

  const hasTargetMatcher = Boolean(rule.match.regex || rule.match.prefix || rule.match.glob);
  if (!hasTargetMatcher) {
    return Boolean(rule.match.args_regex);
  }
  if (!event.target) return false;

  const isFileAction = event.actionType === 'file_read' || event.actionType === 'file_write';
  if (!isFileAction) {
    return matchesSingleTarget(event.target, rule);
  }

  const candidates = precomputedFileCandidates ?? getCandidateFilePaths(event.target, event.cwd);
  if (candidates.length === 0) return false;

  // For allow rules, ALL candidate paths (both original and canonical realpath) must match
  // so a symlink like `.env.example -> .env` cannot exploit an allow rule to bypass a block rule.
  if (rule.action === 'allow') {
    return candidates.every((candidate) => matchesSingleTarget(candidate, rule));
  }

  // For block/warn rules, matching EITHER original OR canonical path triggers the guard.
  return candidates.some((candidate) => matchesSingleTarget(candidate, rule));
}

export function evaluateSecurityRules(
  event: NormalizedHookEvent,
  rules: RuleConfig[],
): RuleMatchResult {
  const isFileAction = event.actionType === 'file_read' || event.actionType === 'file_write';
  const fileCandidates =
    isFileAction && event.target ? getCandidateFilePaths(event.target, event.cwd) : undefined;

  for (const rule of rules) {
    if (matchesRule(event, rule, fileCandidates)) {
      return { matched: true, rule };
    }
  }

  if (fileCandidates?.includes(UNRESOLVED_SYMLINK_SENTINEL)) {
    return { matched: true, rule: UNRESOLVED_SYMLINK_RULE };
  }

  return { matched: false };
}

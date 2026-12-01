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

/**
 * Resolves a file path to its canonical realpath using `fs.realpathSync`.
 * If the file does not exist yet (e.g. a new file write inside a symlinked directory),
 * walks up to the nearest existing ancestor, resolves that ancestor, and re-appends
 * the remaining path segments.
 */
export function resolveCanonicalPath(targetPath: string, cwd?: string): string | undefined {
  if (!targetPath) return undefined;

  const expanded = expandHomePath(targetPath.trim());
  let absolutePath: string;
  try {
    absolutePath = path.isAbsolute(expanded)
      ? path.normalize(expanded)
      : path.resolve(cwd || process.cwd(), expanded);
  } catch {
    return undefined;
  }

  try {
    return fs.realpathSync(absolutePath);
  } catch {
    // File does not exist yet (or is a broken symlink); resolve nearest existing parent
    const missingSegments: string[] = [];
    let current = absolutePath;

    for (let depth = 0; depth < 32; depth++) {
      const parent = path.dirname(current);
      if (parent === current) {
        return undefined;
      }
      missingSegments.unshift(path.basename(current));
      current = parent;

      try {
        const resolvedParent = fs.realpathSync(current);
        return path.join(resolvedParent, ...missingSegments);
      } catch {
        // Keep walking up
      }
    }

    return undefined;
  }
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

  const canonical = resolveCanonicalPath(trimmed, cwd);
  if (canonical) {
    candidates.add(normalizePathForMatch(canonical));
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

export function matchesRule(
  event: NormalizedHookEvent,
  rule: RuleConfig,
  precomputedFileCandidates?: string[],
): boolean {
  if (!rule.enabled) return false;
  if (!targetMatchesAction(rule.target, event.actionType)) return false;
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
  return { matched: false };
}

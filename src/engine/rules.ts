import type { ActionType, NormalizedHookEvent } from '../adapters/types.js';
import type { RuleConfig, RuleTarget } from '../config/schema.js';

export interface RuleMatchResult {
  matched: boolean;
  rule?: RuleConfig;
}

function normalizePathForMatch(value: string): string {
  return value.replace(/\\/g, '/');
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

export function matchesRule(event: NormalizedHookEvent, rule: RuleConfig): boolean {
  if (!rule.enabled) return false;
  if (!targetMatchesAction(rule.target, event.actionType)) return false;
  if (!event.target) return false;

  const { regex, prefix, glob, case_sensitive: caseSensitive } = rule.match;
  const targetValue =
    event.actionType === 'file_read' || event.actionType === 'file_write'
      ? normalizePathForMatch(event.target)
      : event.target;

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

export function evaluateSecurityRules(
  event: NormalizedHookEvent,
  rules: RuleConfig[],
): RuleMatchResult {
  for (const rule of rules) {
    if (matchesRule(event, rule)) {
      return { matched: true, rule };
    }
  }
  return { matched: false };
}

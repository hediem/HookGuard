import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { getDefaultConfig } from './defaults.js';
import type { ConfigCacheSource, LoadConfigOptions, ParseContext } from './loader.js';
import { CONFIG_FILENAMES } from './loader.js';
import { HookGuardConfigSchema, type HookGuardConfig } from './schema.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expandHomePath(filePath: string): string {
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function resolveExtendsPath(refPath: string, baseDir: string): string {
  const expanded = expandHomePath(refPath.trim());
  const candidate = path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    for (const filename of CONFIG_FILENAMES) {
      const nested = path.join(candidate, filename);
      if (fs.existsSync(nested)) return nested;
    }
  }
  return candidate;
}

function canonicalizeVisitedKey(filePath: string): string {
  try {
    return fs.realpathSync(filePath).replace(/\\/g, '/').toLowerCase();
  } catch {
    return path.resolve(filePath).replace(/\\/g, '/').toLowerCase();
  }
}

function mergeRulesById(
  baseRules: unknown[],
  childRules: unknown[],
  options?: LoadConfigOptions,
  parseCtx?: ParseContext,
): unknown[] {
  const byId = new Map<string, unknown>();
  const unnamed: unknown[] = [];

  for (const item of baseRules) {
    if (isPlainObject(item) && typeof item.id === 'string' && item.id.length > 0) {
      byId.set(item.id, item);
    } else {
      unnamed.push(item);
    }
  }

  for (const item of childRules) {
    if (isPlainObject(item) && typeof item.id === 'string' && item.id.length > 0) {
      const existing = byId.get(item.id);
      if (isPlainObject(existing) && existing.locked === true) {
        const msg = `Cannot override locked rule "${item.id}" inherited from extended base policy.`;
        if (options?.preserveLockedOnConflict) {
          if (parseCtx) {
            parseCtx.hadLockedConflict = true;
          }
          process.stderr.write(`[HookGuard] Warning: ${msg} Keeping locked base rule enforced.\n`);
          continue;
        }
        throw new Error(msg);
      }
      byId.set(item.id, item);
    } else {
      unnamed.push(item);
    }
  }

  return [...byId.values(), ...unnamed];
}

function mergeRawConfigObjects(
  base: Record<string, unknown>,
  child: Record<string, unknown>,
  options?: LoadConfigOptions,
  parseCtx?: ParseContext,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };

  for (const [key, childVal] of Object.entries(child)) {
    if (key === 'extends' || childVal === undefined) {
      continue;
    }

    const baseVal = merged[key];
    if (key === 'presets' && Array.isArray(baseVal) && Array.isArray(childVal)) {
      merged[key] = Array.from(new Set([...baseVal, ...childVal]));
    } else if (key === 'rules' && Array.isArray(baseVal) && Array.isArray(childVal)) {
      merged[key] = mergeRulesById(baseVal, childVal, options, parseCtx);
    } else if (isPlainObject(baseVal) && isPlainObject(childVal)) {
      merged[key] = mergeRawConfigObjects(baseVal, childVal, options, parseCtx);
    } else {
      merged[key] = childVal;
    }
  }

  return merged;
}

function loadRawConfigWithExtends(
  rawObj: Record<string, unknown>,
  baseDir: string,
  visited: Set<string>,
  options?: LoadConfigOptions,
  parseCtx?: ParseContext,
): Record<string, unknown> {
  const rawExtends = rawObj.extends;
  if (!rawExtends) {
    return rawObj;
  }

  const extendRefs = Array.isArray(rawExtends)
    ? rawExtends
    : typeof rawExtends === 'string'
      ? [rawExtends]
      : [];

  let accumulated: Record<string, unknown> = {};

  for (const ref of extendRefs) {
    if (typeof ref !== 'string' || ref.trim().length === 0) {
      throw new Error('Invalid "extends" entry: expected non-empty file path string.');
    }
    const targetFile = resolveExtendsPath(ref, baseDir);
    let targetStat: fs.Stats;
    try {
      targetStat = fs.statSync(targetFile);
    } catch {
      throw new Error(`Extended config file not found: "${ref}" (resolved to ${targetFile})`);
    }
    if (parseCtx?.sources) {
      const sourceEntry: ConfigCacheSource = {
        path: targetFile,
        mtimeMs: targetStat.mtimeMs,
        size: targetStat.size,
      };
      parseCtx.sources.push(sourceEntry);
    }

    const visitKey = canonicalizeVisitedKey(targetFile);
    if (visited.has(visitKey)) {
      throw new Error(`Circular config extends detected involving "${targetFile}"`);
    }

    const nextVisited = new Set(visited);
    nextVisited.add(visitKey);

    const parentRaw = YAML.parse(fs.readFileSync(targetFile, 'utf8'));
    if (parentRaw !== null && parentRaw !== undefined && !isPlainObject(parentRaw)) {
      throw new Error(`Expected YAML mapping object in extended config "${targetFile}"`);
    }

    const resolvedParent = parentRaw
      ? loadRawConfigWithExtends(parentRaw, path.dirname(targetFile), nextVisited, options, parseCtx)
      : {};
    accumulated = mergeRawConfigObjects(accumulated, resolvedParent, options, parseCtx);
  }

  return mergeRawConfigObjects(accumulated, rawObj, options, parseCtx);
}

export function parseConfigYamlWithMeta(
  rawYaml: string,
  baseDir: string = process.cwd(),
  sourceFilePath?: string,
  options?: LoadConfigOptions,
  parseCtx?: ParseContext,
): HookGuardConfig {
  const parsed = YAML.parse(rawYaml);
  if (parsed === null || parsed === undefined) {
    return getDefaultConfig();
  }
  if (!isPlainObject(parsed)) {
    return HookGuardConfigSchema.parse(parsed);
  }

  const visited = new Set<string>();
  if (sourceFilePath) {
    visited.add(canonicalizeVisitedKey(sourceFilePath));
  }

  const merged = loadRawConfigWithExtends(parsed, baseDir, visited, options, parseCtx);
  return HookGuardConfigSchema.parse(merged);
}

export function parseConfigYaml(
  rawYaml: string,
  baseDir: string = process.cwd(),
  sourceFilePath?: string,
  options?: LoadConfigOptions,
): HookGuardConfig {
  return parseConfigYamlWithMeta(rawYaml, baseDir, sourceFilePath, options);
}

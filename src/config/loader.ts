import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { getDefaultConfig } from './defaults.js';
import { HookGuardConfigSchema, type HookGuardConfig } from './schema.js';

export const CONFIG_FILENAMES = ['hookguard.yaml', 'hookguard.yml'];

export interface LoadedConfig {
  config: HookGuardConfig;
  configPath: string | null;
}

export function getGlobalConfigDir(): string {
  return process.env.HOOKGUARD_HOME || path.join(os.homedir(), '.hookguard');
}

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

export interface LoadConfigOptions {
  /**
   * When true (used in the PreToolUse hot path), attempting to override a `locked: true`
   * base rule logs a warning and keeps the locked base rule enforced instead of throwing
   * and falling back to generic defaults.
   */
  preserveLockedOnConflict?: boolean;
}

function mergeRulesById(
  baseRules: unknown[],
  childRules: unknown[],
  options?: LoadConfigOptions,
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
      merged[key] = mergeRulesById(baseVal, childVal, options);
    } else if (isPlainObject(baseVal) && isPlainObject(childVal)) {
      merged[key] = mergeRawConfigObjects(baseVal, childVal, options);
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
    if (!fs.existsSync(targetFile)) {
      throw new Error(`Extended config file not found: "${ref}" (resolved to ${targetFile})`);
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
      ? loadRawConfigWithExtends(parentRaw, path.dirname(targetFile), nextVisited, options)
      : {};
    accumulated = mergeRawConfigObjects(accumulated, resolvedParent, options);
  }

  return mergeRawConfigObjects(accumulated, rawObj, options);
}

function isPathInsideDir(childPath: string, parentDir: string): boolean {
  const rel = path.relative(parentDir, childPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Searches upward from `startDir` for a workspace/project `hookguard.yaml` (or `.yml`)
 * without falling back to the global `~/.hookguard/` directory.
 * When `startDir` is inside `os.tmpdir()`, stops walking at `os.tmpdir()` so temporary
 * directories never inherit stray config files from parent user profile folders.
 */
export function findWorkspaceConfigFile(startDir: string): string | null {
  let current = path.resolve(startDir);
  const tmpRoot = path.resolve(os.tmpdir());
  const stopAtTmp = isPathInsideDir(current, tmpRoot);

  while (true) {
    for (const filename of CONFIG_FILENAMES) {
      const candidate = path.join(current, filename);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    if (stopAtTmp && current.toLowerCase() === tmpRoot.toLowerCase()) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return null;
}

export function findConfigFile(startDir: string): string | null {
  const workspaceConfig = findWorkspaceConfigFile(startDir);
  if (workspaceConfig) {
    return workspaceConfig;
  }

  const globalDir = getGlobalConfigDir();
  for (const filename of CONFIG_FILENAMES) {
    const candidate = path.join(globalDir, filename);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Resolves the target config file path for dashboard/CLI mutations (`PUT /api/config`,
 * `POST /api/rules/from-event`). Writes to `explicitPath` if provided, otherwise to the
 * workspace `hookguard.yaml` (creating `<cwd>/hookguard.yaml` if none exists) so project-scoped
 * mutations never silently overwrite the user's global `~/.hookguard/hookguard.yaml`.
 */
export function resolveWritableConfigPath(
  cwd: string = process.cwd(),
  explicitPath?: string,
): string {
  if (explicitPath) {
    return path.resolve(explicitPath);
  }
  return findWorkspaceConfigFile(cwd) ?? path.join(path.resolve(cwd), 'hookguard.yaml');
}

export function parseConfigYaml(
  rawYaml: string,
  baseDir: string = process.cwd(),
  sourceFilePath?: string,
  options?: LoadConfigOptions,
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

  const merged = loadRawConfigWithExtends(parsed, baseDir, visited, options);
  return HookGuardConfigSchema.parse(merged);
}

export function loadConfig(
  cwd: string = process.cwd(),
  explicitPath?: string,
  options?: LoadConfigOptions,
): LoadedConfig {
  const resolvedPath = explicitPath ? path.resolve(explicitPath) : findConfigFile(cwd);

  if (!resolvedPath || !fs.existsSync(resolvedPath)) {
    return {
      config: getDefaultConfig(),
      configPath: null,
    };
  }

  const raw = fs.readFileSync(resolvedPath, 'utf8');
  const config = parseConfigYaml(raw, path.dirname(resolvedPath), resolvedPath, options);

  return {
    config,
    configPath: resolvedPath,
  };
}

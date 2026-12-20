import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultConfig } from './defaults.js';
import type { HookGuardConfig } from './schema.js';

export const CONFIG_FILENAMES = ['hookguard.yaml', 'hookguard.yml'];

/**
 * Bump whenever HookGuardConfigSchema defaults or structure change so stale
 * cached configs are automatically invalidated after an upgrade.
 */
const CONFIG_CACHE_VERSION = 5;
const MAX_CONFIG_CACHE_ENTRIES = 16;

export interface ConfigCacheSource {
  path: string;
  mtimeMs: number;
  size: number;
}

interface ConfigCacheEntry {
  sources: ConfigCacheSource[];
  config: HookGuardConfig;
  cachedAt: number;
}

interface ConfigCacheFile {
  version: number;
  entries: Record<string, ConfigCacheEntry>;
}

export interface ParseContext {
  sources?: ConfigCacheSource[];
  hadLockedConflict?: boolean;
}

export interface LoadedConfig {
  config: HookGuardConfig;
  configPath: string | null;
}

export interface LoadConfigOptions {
  /**
   * When true (used in the PreToolUse hot path), attempting to override a `locked: true`
   * base rule logs a warning and keeps the locked base rule enforced instead of throwing
   * and falling back to generic defaults.
   */
  preserveLockedOnConflict?: boolean;
}

export function getGlobalConfigDir(): string {
  return process.env.HOOKGUARD_HOME || path.join(os.homedir(), '.hookguard');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

function getConfigCachePath(): string {
  return path.join(getGlobalConfigDir(), '.config-cache.json');
}

function normalizeCacheKeyPath(filePath: string): string {
  return path.resolve(filePath).replace(/\\/g, '/').toLowerCase();
}

function shouldUseConfigCache(resolvedPath: string): boolean {
  if (process.env.HOOKGUARD_NO_CONFIG_CACHE === '1') {
    return false;
  }
  const tmpRoot = path.resolve(os.tmpdir());
  const globalDir = path.resolve(getGlobalConfigDir());
  // Avoid polluting the user's global cache when unit tests load configs from os.tmpdir()
  if (isPathInsideDir(resolvedPath, tmpRoot) && !isPathInsideDir(globalDir, tmpRoot)) {
    return false;
  }
  return true;
}

function readConfigCacheFile(): ConfigCacheFile | null {
  try {
    const raw = fs.readFileSync(getConfigCachePath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<ConfigCacheFile>;
    if (
      parsed &&
      parsed.version === CONFIG_CACHE_VERSION &&
      isPlainObject(parsed.entries)
    ) {
      return parsed as ConfigCacheFile;
    }
  } catch {
    // Missing or corrupt cache file: fail open to normal YAML parse
  }
  return null;
}

function readCachedConfig(
  cacheKey: string,
  primaryPath: string,
  primaryStat: fs.Stats,
): HookGuardConfig | null {
  const cacheFile = readConfigCacheFile();
  if (!cacheFile) return null;

  const entry = cacheFile.entries[cacheKey];
  if (
    !entry ||
    !Array.isArray(entry.sources) ||
    entry.sources.length === 0 ||
    !isPlainObject(entry.config)
  ) {
    return null;
  }

  for (const src of entry.sources) {
    if (!src || typeof src.path !== 'string') return null;
    try {
      const stat = src.path === primaryPath ? primaryStat : fs.statSync(src.path);
      if (stat.mtimeMs !== src.mtimeMs || stat.size !== src.size) {
        return null;
      }
    } catch {
      return null;
    }
  }

  return entry.config;
}

function writeCachedConfig(
  cacheKey: string,
  sources: ConfigCacheSource[],
  config: HookGuardConfig,
): void {
  const cachePath = getConfigCachePath();
  let tmpPath: string | null = null;
  try {
    const existing = readConfigCacheFile();
    const entries: Record<string, ConfigCacheEntry> = existing ? { ...existing.entries } : {};
    entries[cacheKey] = {
      sources,
      config,
      cachedAt: Date.now(),
    };

    const keys = Object.keys(entries);
    if (keys.length > MAX_CONFIG_CACHE_ENTRIES) {
      keys.sort((a, b) => (entries[b]?.cachedAt ?? 0) - (entries[a]?.cachedAt ?? 0));
      for (const staleKey of keys.slice(MAX_CONFIG_CACHE_ENTRIES)) {
        delete entries[staleKey];
      }
    }

    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    tmpPath = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    const payload: ConfigCacheFile = {
      version: CONFIG_CACHE_VERSION,
      entries,
    };
    fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmpPath, cachePath);
    tmpPath = null;
  } catch {
    // Best-effort cache write; clean up orphan temp file if rename failed under contention
    if (tmpPath) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

/**
 * Loads `hookguard.yaml` (with `extends:` resolution and `.config-cache.json` hot-path caching).
 * When no config file exists or `.config-cache.json` hits, `yaml` and `zod` are NEVER imported
 * or parsed by V8.
 */
export async function loadConfig(
  cwd: string = process.cwd(),
  explicitPath?: string,
  options?: LoadConfigOptions,
): Promise<LoadedConfig> {
  const resolvedPath = explicitPath ? path.resolve(explicitPath) : findConfigFile(cwd);

  if (!resolvedPath) {
    return {
      config: getDefaultConfig(),
      configPath: null,
    };
  }

  let primaryStat: fs.Stats;
  try {
    primaryStat = fs.statSync(resolvedPath);
  } catch {
    return {
      config: getDefaultConfig(),
      configPath: null,
    };
  }

  const canUseCache = shouldUseConfigCache(resolvedPath);
  const cacheKey = canUseCache
    ? `${normalizeCacheKeyPath(resolvedPath)}|${options?.preserveLockedOnConflict ? '1' : '0'}`
    : '';

  if (canUseCache) {
    const cached = readCachedConfig(cacheKey, resolvedPath, primaryStat);
    if (cached) {
      return {
        config: cached,
        configPath: resolvedPath,
      };
    }
  }

  const raw = fs.readFileSync(resolvedPath, 'utf8');
  const parseCtx: ParseContext = {
    sources: [
      {
        path: resolvedPath,
        mtimeMs: primaryStat.mtimeMs,
        size: primaryStat.size,
      },
    ],
    hadLockedConflict: false,
  };

  // Lazy-load `yaml` + `zod` schema validator ONLY on a cache miss
  const { parseConfigYamlWithMeta } = await import('./yaml-parser.js');
  const config = parseConfigYamlWithMeta(
    raw,
    path.dirname(resolvedPath),
    resolvedPath,
    options,
    parseCtx,
  );

  if (canUseCache && !parseCtx.hadLockedConflict && parseCtx.sources) {
    writeCachedConfig(cacheKey, parseCtx.sources, config);
  }

  return {
    config,
    configPath: resolvedPath,
  };
}

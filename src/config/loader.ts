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

export function findConfigFile(startDir: string): string | null {
  let current = path.resolve(startDir);

  while (true) {
    for (const filename of CONFIG_FILENAMES) {
      const candidate = path.join(current, filename);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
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

export function parseConfigYaml(rawYaml: string): HookGuardConfig {
  const parsed = YAML.parse(rawYaml);
  if (parsed === null || parsed === undefined) {
    return getDefaultConfig();
  }
  return HookGuardConfigSchema.parse(parsed);
}

export function loadConfig(cwd: string = process.cwd(), explicitPath?: string): LoadedConfig {
  const resolvedPath = explicitPath ? path.resolve(explicitPath) : findConfigFile(cwd);

  if (!resolvedPath || !fs.existsSync(resolvedPath)) {
    return {
      config: getDefaultConfig(),
      configPath: null,
    };
  }

  const raw = fs.readFileSync(resolvedPath, 'utf8');
  const config = parseConfigYaml(raw);

  return {
    config,
    configPath: resolvedPath,
  };
}

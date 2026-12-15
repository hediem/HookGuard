import fs from 'node:fs';
import path from 'node:path';

export function findBinaryInPath(binName: string, pathEnvOverride?: string): string | undefined {
  const pathEnv =
    pathEnvOverride !== undefined ? pathEnvOverride : process.env.PATH || process.env.Path || '';
  if (!pathEnv) return undefined;

  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const candidates =
    process.platform === 'win32'
      ? [`${binName}.cmd`, `${binName}.exe`, `${binName}.ps1`, binName]
      : [binName];

  for (const dir of dirs) {
    for (const candidate of candidates) {
      const fullPath = path.join(dir, candidate);
      try {
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          return fullPath;
        }
      } catch {
        // Ignore unreadable PATH segments
      }
    }
  }
  return undefined;
}

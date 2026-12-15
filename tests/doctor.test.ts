import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDoctorDiagnostics } from '../src/commands/doctor.js';
import { initHookGuard } from '../src/commands/init.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-doctor-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('hookguard doctor', () => {
  it('passes all diagnostics in an initialized project workspace', async () => {
    const dir = makeTempDir();
    const fakeHome = makeTempDir();
    const dbPath = path.join(dir, 'data.db');
    initHookGuard({ cwd: dir, homeDir: fakeHome, agent: 'all' });

    const report = await runDoctorDiagnostics({ cwd: dir, dbPath });
    expect(report.ok).toBe(true);

    const byId = new Map(report.checks.map((c) => [c.id, c]));
    expect(byId.get('node-version')?.status).toBe('pass');
    expect(byId.get('config-validation')?.status).toBe('pass');
    expect(byId.get('agent-hooks')?.status).toBe('pass');
    expect(byId.get('sqlite-health')?.status).toBe('pass');
    expect(byId.get('self-test')?.status).toBe('pass');
  });

  it('reports fail on invalid hookguard.yaml and corrupted agent hook JSON', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');
    fs.writeFileSync(path.join(dir, 'hookguard.yaml'), 'version: [broken: yaml:', 'utf8');
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), '{invalid json', 'utf8');

    const report = await runDoctorDiagnostics({ cwd: dir, dbPath });
    expect(report.ok).toBe(false);

    const byId = new Map(report.checks.map((c) => [c.id, c]));
    expect(byId.get('config-validation')?.status).toBe('fail');
    expect(byId.get('agent-hooks')?.status).toBe('fail');
  });

  it('runs via CLI with --json and returns exit code 0 when healthy', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');
    initHookGuard({ cwd: dir, agent: 'claude-code' });

    const res = spawnSync(process.execPath, [CLI_PATH, 'doctor', '--json'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, HOOKGUARD_DB: dbPath },
    });

    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout) as { ok: boolean; checks: Array<{ id: string; status: string }> };
    expect(parsed.ok).toBe(true);
    expect(parsed.checks.find((c) => c.id === 'self-test')?.status).toBe('pass');
  });
});

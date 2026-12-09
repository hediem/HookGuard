import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';

let previousHome: string | undefined;
let isolatedHomeDir: string | undefined;

beforeEach(() => {
  previousHome = process.env.HOOKGUARD_HOME;
  isolatedHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-test-home-'));
  process.env.HOOKGUARD_HOME = isolatedHomeDir;
});

afterEach(() => {
  if (previousHome === undefined) {
    delete process.env.HOOKGUARD_HOME;
  } else {
    process.env.HOOKGUARD_HOME = previousHome;
  }

  if (isolatedHomeDir && fs.existsSync(isolatedHomeDir)) {
    fs.rmSync(isolatedHomeDir, { recursive: true, force: true });
    isolatedHomeDir = undefined;
  }
});

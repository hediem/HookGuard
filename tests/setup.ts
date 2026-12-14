import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';

let previousHome: string | undefined;
let previousDb: string | undefined;
let previousAgSummaries: string | undefined;
let isolatedHomeDir: string | undefined;

beforeEach(() => {
  previousHome = process.env.HOOKGUARD_HOME;
  previousDb = process.env.HOOKGUARD_DB;
  previousAgSummaries = process.env.HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB;
  isolatedHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-test-home-'));
  process.env.HOOKGUARD_HOME = isolatedHomeDir;
  process.env.HOOKGUARD_DB = path.join(isolatedHomeDir, 'data.db');
  process.env.HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB = 'off';
});

afterEach(() => {
  if (previousHome === undefined) {
    delete process.env.HOOKGUARD_HOME;
  } else {
    process.env.HOOKGUARD_HOME = previousHome;
  }

  if (previousDb === undefined) {
    delete process.env.HOOKGUARD_DB;
  } else {
    process.env.HOOKGUARD_DB = previousDb;
  }

  if (previousAgSummaries === undefined) {
    delete process.env.HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB;
  } else {
    process.env.HOOKGUARD_ANTIGRAVITY_SUMMARIES_DB = previousAgSummaries;
  }

  if (isolatedHomeDir && fs.existsSync(isolatedHomeDir)) {
    fs.rmSync(isolatedHomeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    isolatedHomeDir = undefined;
  }
});

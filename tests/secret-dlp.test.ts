import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { parseConfigYaml } from '../src/config/yaml-parser.js';
import { SecretDlpSchema } from '../src/config/schema.js';
import { evaluateSecretDlp, scanTextForSecrets } from '../src/engine/secret-dlp.js';

const CLI_PATH = path.resolve(process.cwd(), 'dist', 'cli.js');
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookguard-dlp-'));
  tempDirs.push(dir);
  return dir;
}

function makeEvent(overrides: Partial<NormalizedHookEvent> = {}): NormalizedHookEvent {
  return {
    agent: 'claude-code',
    phase: 'pre',
    sessionId: 'dlp-sess',
    toolName: 'Write',
    actionType: 'file_write',
    target: 'src/config.ts',
    cwd: '/repo',
    rawInputChars: 100,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

// Construct test tokens dynamically so static scanners don't flag synthetic test fixtures
const FAKE_OPENAI = ['sk-proj-', 'AbCdEfGhIjKlMnOpQrStUvWxYz123456'].join('');
const FAKE_GITHUB = ['ghp_', '1234567890abcdefghijklmnopqrstuvwxyz'].join('');
const FAKE_AWS = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
const FAKE_GOOGLE = ['AIza', 'SyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe'].join('');
const FAKE_SLACK = ['xoxb-', '123456789012-123456789012-AbCdEfGhIjKl'].join('');
const FAKE_PEM = ['-----BEGIN RSA ', 'PRIVATE KEY-----\nMIIEowIBAAKCAQEA'].join('');
const FAKE_JWT = [
  'Bearer ',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.',
  'eyJzdWIiOiIxMjM0NTY3ODkwIn0.',
  'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
].join('');

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Secret / PII DLP Scanner', () => {
  it('detects OpenAI/Anthropic, GitHub, AWS, Google, Slack, PEM, and JWT secrets and redacts them', () => {
    const cfg = SecretDlpSchema.parse({});
    const samples: Array<[string, string]> = [
      [FAKE_OPENAI, 'dlp-openai-anthropic-key'],
      [FAKE_GITHUB, 'dlp-github-token'],
      [FAKE_AWS, 'dlp-aws-access-key'],
      [FAKE_GOOGLE, 'dlp-google-api-key'],
      [FAKE_SLACK, 'dlp-slack-token'],
      [FAKE_PEM, 'dlp-private-key-pem'],
      [FAKE_JWT, 'dlp-jwt-bearer'],
    ];

    for (const [secret, expectedId] of samples) {
      const res = evaluateSecretDlp(
        makeEvent({ contentPreview: `export const KEY = "${secret}";` }),
        cfg,
      );
      expect(res.triggered, `Expected DLP to catch ${expectedId}`).toBe(true);
      expect(res.decision).toBe('block');
      expect(res.finding?.detectorId).toBe(expectedId);
      // Raw secret must NEVER appear in the alert reason
      expect(res.reason).not.toContain(secret);
    }
  });

  it('detects secrets passed in shell commands (e.g. curl with Bearer token or API key)', () => {
    const cfg = SecretDlpSchema.parse({});
    const res = evaluateSecretDlp(
      makeEvent({
        toolName: 'Bash',
        actionType: 'shell',
        target: `curl -H "Authorization: ${FAKE_JWT}" https://api.example.com/v1/data`,
      }),
      cfg,
    );
    expect(res.triggered).toBe(true);
    expect(res.decision).toBe('block');
    expect(res.finding?.detectorId).toBe('dlp-jwt-bearer');
  });

  it('respects ignore_paths, allowlist_patterns, and optional entropy detection', () => {
    const cfg = SecretDlpSchema.parse({
      allowlist_patterns: ['^sk-proj-AbCdEf'],
      entropy_detection: true,
      entropy_threshold: 4.2,
    });

    // Allowlisted token should pass
    expect(scanTextForSecrets(`const k = "${FAKE_OPENAI}";`, cfg)).toBeUndefined();

    // Ignored test file path should pass
    const ignoredTest = evaluateSecretDlp(
      makeEvent({ target: 'tests/auth.test.ts', contentPreview: `const t = "${FAKE_GITHUB}";` }),
      cfg,
    );
    expect(ignoredTest.triggered).toBe(false);

    // High-entropy hardcoded secret assignment should trigger when entropy_detection is enabled
    const syntheticHighEntropy = ['a9F3kL8m', 'Q2xZ7pW4', 'vN6cR1tY', '5bH0jD8s'].join('');
    const highEntropy = scanTextForSecrets(
      `const api_key = "${syntheticHighEntropy}";`,
      cfg,
    );
    expect(highEntropy?.detectorId).toBe('dlp-high-entropy-secret');

    // Low-entropy placeholder assignment should NOT trigger
    const lowEntropyPlaceholder = 'a'.repeat(24);
    const lowEntropy = scanTextForSecrets(`const api_key = "${lowEntropyPlaceholder}";`, cfg);
    expect(lowEntropy).toBeUndefined();

    // Invalid allowlist regex should fail config validation
    expect(() =>
      parseConfigYaml(`
version: 1
secret_dlp:
  allowlist_patterns:
    - "[unclosed"
`),
    ).toThrow(/Invalid regex pattern/);
  });

  it('blocks hardcoded secrets end-to-end via hookguard check for Claude Code Write tool', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data.db');

    const res = spawnSync(process.execPath, [CLI_PATH, 'check'], {
      cwd: dir,
      input: JSON.stringify({
        session_id: 'dlp-e2e',
        hook_event_name: 'PreToolUse',
        cwd: dir,
        tool_name: 'Write',
        tool_input: {
          file_path: 'src/client.ts',
          content: `const token = "${FAKE_GITHUB}";\n`,
        },
      }),
      encoding: 'utf8',
      env: { ...process.env, HOOKGUARD_DB: dbPath },
    });

    expect(res.status).toBe(0);
    const out = JSON.parse(res.stdout.trim()) as {
      hookSpecificOutput: { permissionDecision: string; permissionDecisionReason?: string };
    };
    expect(out.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain('Secret DLP');
    expect(out.hookSpecificOutput.permissionDecisionReason).not.toContain(FAKE_GITHUB);
  });
});

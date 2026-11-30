import { describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { RECOMMENDED_RULES } from '../src/config/defaults.js';
import { evaluateSecurityRules } from '../src/engine/rules.js';

function makeEvent(overrides: Partial<NormalizedHookEvent>): NormalizedHookEvent {
  return {
    agent: 'claude-code',
    phase: 'pre',
    sessionId: 'sess-1',
    toolName: 'Bash',
    actionType: 'shell',
    target: 'npm test',
    cwd: '/repo',
    rawInputChars: 20,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Security Rule Engine', () => {
  it('blocks rm -rf commands', () => {
    const res = evaluateSecurityRules(
      makeEvent({ target: 'rm -rf /tmp/build' }),
      RECOMMENDED_RULES,
    );
    expect(res.matched).toBe(true);
    expect(res.rule?.id).toBe('block-rm-rf');
    expect(res.rule?.action).toBe('block');
  });

  it('blocks git force push variants', () => {
    for (const cmd of ['git push --force origin main', 'git push -f', 'git push --force-with-lease']) {
      const res = evaluateSecurityRules(makeEvent({ target: cmd }), RECOMMENDED_RULES);
      expect(res.matched).toBe(true);
      expect(res.rule?.id).toBe('block-git-force-push');
    }
  });

  it('blocks git reset --hard via prefix match', () => {
    const res = evaluateSecurityRules(
      makeEvent({ target: 'git reset --hard HEAD~1' }),
      RECOMMENDED_RULES,
    );
    expect(res.matched).toBe(true);
    expect(res.rule?.id).toBe('block-git-reset-hard');
  });

  it('blocks reading .env and private key files on Windows and Unix paths', () => {
    for (const filePath of [
      '/workspace/project/.env',
      'C:\\Users\\dev\\app\\.env.production',
      '/home/user/.ssh/id_rsa',
      'certs/server.pem',
    ]) {
      const res = evaluateSecurityRules(
        makeEvent({ toolName: 'read_file', actionType: 'file_read', target: filePath }),
        RECOMMENDED_RULES,
      );
      expect(res.matched).toBe(true);
      expect(res.rule?.id).toBe('protect-env-files');
      expect(res.rule?.action).toBe('block');
    }
  });

  it('warns on shell command reading .env', () => {
    const res = evaluateSecurityRules(
      makeEvent({ target: 'cat .env' }),
      RECOMMENDED_RULES,
    );
    expect(res.matched).toBe(true);
    expect(res.rule?.id).toBe('warn-env-in-command');
    expect(res.rule?.action).toBe('warn');
  });

  it('allows safe commands and normal source file reads', () => {
    const safeCmd = evaluateSecurityRules(makeEvent({ target: 'pnpm test' }), RECOMMENDED_RULES);
    expect(safeCmd.matched).toBe(false);

    const safeFile = evaluateSecurityRules(
      makeEvent({ toolName: 'Read', actionType: 'file_read', target: 'src/index.ts' }),
      RECOMMENDED_RULES,
    );
    expect(safeFile.matched).toBe(false);
  });
});

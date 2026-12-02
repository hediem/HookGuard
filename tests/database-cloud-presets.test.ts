import { describe, expect, it } from 'vitest';
import type { NormalizedHookEvent } from '../src/adapters/types.js';
import { getDefaultConfig, resolveEffectiveRules } from '../src/config/defaults.js';
import { HookGuardConfigSchema } from '../src/config/schema.js';
import { evaluateHookEvent } from '../src/engine/evaluator.js';

function makeEvent(target: string): NormalizedHookEvent {
  return {
    agent: 'claude-code',
    phase: 'pre',
    sessionId: 'preset-sess',
    toolName: 'Bash',
    actionType: 'shell',
    target,
    cwd: '/repo',
    rawInputChars: target.length,
    rawOutputChars: 0,
    isError: false,
    timestamp: Date.now(),
  };
}

describe('database-safe preset', () => {
  it('blocks DROP TABLE/DATABASE, SQL TRUNCATE, DELETE without WHERE, and prisma migrate reset', () => {
    const config = HookGuardConfigSchema.parse({ presets: ['recommended', 'database-safe'] });
    const blocked = [
      'psql -c "DROP TABLE users;"',
      'mysql -e "drop database production"',
      'psql -c "DROP SCHEMA public CASCADE;"',
      'psql -c "TRUNCATE TABLE audit_logs;"',
      'psql -c "TRUNCATE sessions;"',
      'psql -c "DELETE FROM users;"',
      'sqlite3 app.db "DELETE FROM orders"',
      'npx prisma migrate reset --force',
      'pnpm drizzle-kit drop',
    ];

    for (const cmd of blocked) {
      const res = evaluateHookEvent(makeEvent(cmd), config, {
        recentEvents: [],
        sessionSpentUsd: 0,
        sessionAlreadyWarned: false,
      });
      expect(res.decision, `Expected database-safe to block: ${cmd}`).toBe('block');
    }
  });

  it('allows safe DB queries (DELETE with WHERE, SELECT, prisma migrate dev, unix truncate -s)', () => {
    const config = HookGuardConfigSchema.parse({ presets: ['recommended', 'database-safe'] });
    const allowed = [
      'psql -c "DELETE FROM users WHERE id = 42;"',
      'psql -c "SELECT * FROM users LIMIT 10;"',
      'npx prisma migrate dev --name add_users',
      'truncate -s 0 app.log',
    ];

    for (const cmd of allowed) {
      const res = evaluateHookEvent(makeEvent(cmd), config, {
        recentEvents: [],
        sessionSpentUsd: 0,
        sessionAlreadyWarned: false,
      });
      expect(res.decision, `Expected database-safe to allow: ${cmd}`).toBe('allow');
    }
  });
});

describe('cloud-safe preset', () => {
  it('blocks terraform destroy, kubectl delete ns/--all, aws s3 rm --recursive, and docker compose down -v', () => {
    const config = HookGuardConfigSchema.parse({ presets: ['recommended', 'cloud-safe'] });
    const blocked = [
      'terraform destroy -auto-approve',
      'tofu destroy',
      'terraform apply -destroy',
      'kubectl delete namespace staging',
      'kubectl delete ns prod',
      'kubectl delete pods --all',
      'kubectl delete svc --all-namespaces',
      'kubectl delete pod my-pod -A',
      'aws s3 rm s3://prod-bucket/data --recursive',
      'aws s3 rb s3://prod-bucket --force',
      'docker compose down -v',
      'docker-compose down --volumes',
    ];

    for (const cmd of blocked) {
      const res = evaluateHookEvent(makeEvent(cmd), config, {
        recentEvents: [],
        sessionSpentUsd: 0,
        sessionAlreadyWarned: false,
      });
      expect(res.decision, `Expected cloud-safe to block: ${cmd}`).toBe('block');
    }
  });

  it('allows safe cloud commands, stays opt-in by default, and supports per-rule override', () => {
    const config = HookGuardConfigSchema.parse({ presets: ['recommended', 'cloud-safe'] });
    const allowed = [
      'terraform plan',
      'terraform apply',
      'kubectl delete pod api-123 -n dev',
      'aws s3 ls s3://prod-bucket',
      'aws s3 rm s3://prod-bucket/tmp/one-file.txt',
      'docker compose down',
    ];

    for (const cmd of allowed) {
      const res = evaluateHookEvent(makeEvent(cmd), config, {
        recentEvents: [],
        sessionSpentUsd: 0,
        sessionAlreadyWarned: false,
      });
      expect(res.decision, `Expected cloud-safe to allow: ${cmd}`).toBe('allow');
    }

    // Opt-in verification: default recommended preset does not enable cloud-safe or database-safe
    const defaultRes = evaluateHookEvent(makeEvent('terraform destroy'), getDefaultConfig(), {
      recentEvents: [],
      sessionSpentUsd: 0,
      sessionAlreadyWarned: false,
    });
    expect(defaultRes.decision).toBe('allow');

    // User can override/disable an individual preset rule
    const overridden = HookGuardConfigSchema.parse({
      presets: ['recommended', 'cloud-safe'],
      rules: [
        {
          id: 'cloud-block-terraform-destroy',
          enabled: false,
          target: 'command',
          match: { prefix: 'terraform destroy' },
          action: 'block',
          message: 'disabled',
        },
      ],
    });
    expect(resolveEffectiveRules(overridden).some((r) => r.id === 'cloud-block-terraform-destroy')).toBe(
      false,
    );
  });
});

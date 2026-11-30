import { HookGuardConfigSchema, type HookGuardConfig, type RuleConfig } from './schema.js';

export const RECOMMENDED_RULES: RuleConfig[] = [
  {
    id: 'allow-env-examples',
    description: 'Allow reading safe .env template/example files',
    enabled: true,
    target: 'file_read',
    match: {
      glob: ['**/.env.example', '**/.env.sample', '**/.env.template'],
      case_sensitive: false,
    },
    action: 'allow',
    message: 'Allowed reading non-sensitive .env template file.',
  },
  {
    id: 'block-rm-rf',
    description: 'Prevent recursive forced deletion (Unix & Windows)',
    enabled: true,
    target: 'command',
    match: {
      regex:
        '(^|[;&|]\\s*)rm\\s+((-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)|(-r\\s+-f|-f\\s+-r|--recursive\\s+--force|--force\\s+--recursive))|(^|[;&|]\\s*)(Remove-Item|ri)\\b.*(-Recurse|-r\\b).*(-Force|-fo\\b)|(^|[;&|]\\s*)(rmdir|rd)\\s+/s\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Blocked destructive recursive delete command. Run manually if intended.',
  },
  {
    id: 'block-git-force-push',
    description: 'Prevent force pushing to remote branches',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\bgit\\s+push\\b.*(--force|-f\\b|--force-with-lease)',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Blocked git force push to protect remote history.',
  },
  {
    id: 'block-git-reset-hard',
    description: 'Prevent hard git resets that discard uncommitted work',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\bgit\\s+reset\\s+--hard\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: "Blocked 'git reset --hard'. Stash or commit changes first.",
  },
  {
    id: 'block-curl-pipe-shell',
    description: 'Prevent piping remote scripts directly into a shell',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\b(curl|wget)\\b.*\\|\\s*(sh|bash|zsh|pwsh|powershell)\\b|\\b(irm|Invoke-RestMethod)\\b.*\\|\\s*(iex|Invoke-Expression)\\b',
      case_sensitive: false,
    },
    action: 'block',
    message: 'Blocked remote script piped directly to shell execution.',
  },
  {
    id: 'protect-env-files',
    description: 'Block reading or overwriting sensitive .env and private key files',
    enabled: true,
    target: 'any',
    match: {
      glob: ['**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/*id_rsa*'],
      case_sensitive: false,
    },
    action: 'block',
    message: 'Access to sensitive environment or key file blocked by HookGuard.',
  },
  {
    id: 'warn-env-in-command',
    description: 'Warn when shell commands inspect .env files',
    enabled: true,
    target: 'command',
    match: {
      regex: '\\b(cat|type|Get-Content|gc|head|tail|less|more|grep|Select-String|sed|awk)\\b.*\\.env\\b',
      case_sensitive: false,
    },
    action: 'warn',
    message: 'Shell command attempts to read a .env file.',
  },
];

export function getDefaultConfig(): HookGuardConfig {
  return HookGuardConfigSchema.parse({});
}

export function resolveEffectiveRules(config: HookGuardConfig): RuleConfig[] {
  const byId = new Map<string, RuleConfig>();

  if (config.presets.includes('recommended')) {
    for (const rule of RECOMMENDED_RULES) {
      byId.set(rule.id, rule);
    }
  }

  // User-defined rules override preset rules with the same ID, preserving order
  for (const rule of config.rules) {
    byId.set(rule.id, rule);
  }

  return Array.from(byId.values()).filter((r) => r.enabled);
}

export const DEFAULT_CONFIG_YAML = `version: 1

# enforce: actively block/warn matching tool calls
# audit: log all findings without blocking agent execution
mode: enforce

# Built-in recommended rules cover rm -rf / Remove-Item -Recurse -Force,
# git push --force, git reset --hard, curl|sh, and .env/key protection.
presets:
  - recommended

# Add custom rules below (or override a built-in rule by reusing its id)
rules: []

loop_detection:
  enabled: true
  max_repeated_failures: 3
  max_same_command: 5
  command_window_seconds: 180
  file_thrash_threshold: 6
  file_thrash_window_seconds: 120
  action: block

budget:
  enabled: true
  session_limit_usd: 5.0
  warn_at_percent: 80
  block_at_percent: 100
  on_exceed: block
  estimation:
    chars_per_token: 4
    base_step_input_tokens: 1500
    default_input_cost_per_1m: 3.0
    default_output_cost_per_1m: 15.0

ui:
  host: "127.0.0.1"
  port: 4317
`;

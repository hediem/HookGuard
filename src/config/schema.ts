import { z } from 'zod';

export const RuleTargetSchema = z.enum(['command', 'file_read', 'file_write', 'mcp', 'any']);
export const RuleActionSchema = z.enum(['block', 'warn', 'allow']);

export const RuleMatchSchema = z
  .object({
    regex: z.string().min(1).optional(),
    prefix: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    glob: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    args_regex: z.string().min(1).optional(),
    case_sensitive: z.boolean().default(false),
  })
  .superRefine((m, ctx) => {
    if (!m.regex && !m.prefix && !m.glob && !m.args_regex) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Rule match must specify at least one of regex, prefix, glob, or args_regex',
      });
    }
    if (m.regex) {
      try {
        new RegExp(m.regex, m.case_sensitive ? '' : 'i');
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['regex'],
          message: `Invalid regex pattern: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
    if (m.args_regex) {
      try {
        new RegExp(m.args_regex, m.case_sensitive ? '' : 'i');
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['args_regex'],
          message: `Invalid args_regex pattern: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  });

export const RuleSchema = z.object({
  id: z.string().min(1),
  description: z.string().optional(),
  enabled: z.boolean().default(true),
  locked: z.boolean().optional(),
  target: RuleTargetSchema.default('any'),
  match: RuleMatchSchema,
  action: RuleActionSchema.default('block'),
  message: z.string().min(1),
});

export const LoopDetectionSchema = z.object({
  enabled: z.boolean().default(true),
  max_repeated_failures: z.number().int().min(1).default(3),
  max_same_command: z.number().int().min(2).default(5),
  command_window_seconds: z.number().int().min(10).default(180),
  file_thrash_threshold: z.number().int().min(2).default(10),
  file_thrash_window_seconds: z.number().int().min(10).default(120),
  file_thrash_action: z.enum(['block', 'warn']).default('warn'),
  action: z.enum(['block', 'warn']).default('block'),
});

export const BudgetEstimationSchema = z.object({
  chars_per_token: z.number().positive().default(4),
  base_step_input_tokens: z.number().nonnegative().default(1500),
  default_input_cost_per_1m: z.number().nonnegative().default(3.0),
  default_output_cost_per_1m: z.number().nonnegative().default(15.0),
  cached_input_cost_per_1m: z.number().nonnegative().default(0.3),
  cached_context_growth_per_call: z.number().nonnegative().default(0),
});

export const BudgetSchema = z.object({
  enabled: z.boolean().default(true),
  session_limit_usd: z.number().positive().default(5.0),
  daily_limit_usd: z.number().positive().optional(),
  project_limit_usd: z.number().positive().optional(),
  warn_at_percent: z.number().min(1).max(100).default(80),
  block_at_percent: z.number().min(1).max(200).default(100),
  on_exceed: z.enum(['block', 'warn']).default('block'),
  max_calls_per_session: z.number().int().min(1).optional(),
  warn_calls_at_percent: z.number().min(1).max(100).default(80),
  safe_pause_guidance: z.boolean().default(true),
  exact_usage_ingestion: z.boolean().default(true),
  estimation: BudgetEstimationSchema.default({}),
});

export const ConcurrencyGuardSchema = z
  .object({
    enabled: z.boolean().default(false),
    max_concurrent: z.number().int().min(1).default(1),
    stale_after_seconds: z.number().int().min(10).default(600),
    patterns: z
      .array(z.string().min(1))
      .default([
        '\\b(next|vite|nuxt|turbo)\\s+build\\b',
        '\\b(pnpm|npm|yarn)\\s+(run\\s+)?build\\b',
        '\\bplaywright\\s+test\\b',
        '\\bdocker\\s+(compose\\s+)?(build|up|run)\\b',
      ]),
    action: z.enum(['block', 'warn']).default('block'),
  })
  .superRefine((cfg, ctx) => {
    for (let i = 0; i < cfg.patterns.length; i++) {
      try {
        new RegExp(cfg.patterns[i], 'i');
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['patterns', i],
          message: `Invalid regex pattern: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  });

export const BloatDetectionSchema = z.object({
  enabled: z.boolean().default(false),
  max_handoff_bytes: z.number().int().min(256).default(4096),
  handoff_globs: z.array(z.string().min(1)).default(['**/HANDOFF.md', '**/handoff.md']),
  max_doc_writes_without_code: z.number().int().min(2).default(6),
  doc_window_seconds: z.number().int().min(30).default(300),
  action: z.enum(['block', 'warn']).default('warn'),
});

export const SecretDlpSchema = z
  .object({
    enabled: z.boolean().default(true),
    action: z.enum(['block', 'warn']).default('block'),
    scan_file_writes: z.boolean().default(true),
    scan_shell_commands: z.boolean().default(true),
    scan_mcp_calls: z.boolean().default(true),
    entropy_detection: z.boolean().default(false),
    entropy_threshold: z.number().min(3.0).max(6.0).default(4.5),
    allowlist_patterns: z.array(z.string().min(1)).default([]),
    ignore_paths: z
      .array(z.string().min(1))
      .default([
        '**/*.test.*',
        '**/*.spec.*',
      ]),
  })
  .superRefine((cfg, ctx) => {
    for (let i = 0; i < cfg.allowlist_patterns.length; i++) {
      try {
        new RegExp(cfg.allowlist_patterns[i], 'i');
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['allowlist_patterns', i],
          message: `Invalid regex pattern: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  });

export const UiConfigSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(1024).max(65535).default(4317),
});

export const TokenMisuseSchema = z.object({
  enabled: z.boolean().default(true),
  max_step_tokens: z.number().int().min(500).default(30000),
  spike_action: z.enum(['block', 'warn']).default('warn'),
  zero_progress_call_threshold: z.number().int().min(3).default(80),
  zero_progress_token_threshold: z.number().int().min(1000).default(2000000),
  misuse_action: z.enum(['block', 'warn']).default('warn'),
  warn_cooldown_calls: z.number().int().min(1).max(200).default(15),
});

export const NotificationsSchema = z.object({
  enabled: z.boolean().default(false),
  webhook_url: z.string().url().optional(),
  on_decisions: z.array(z.enum(['block', 'warn'])).default(['block']),
  timeout_ms: z.number().int().min(500).max(10000).default(3000),
  telegram_chat_id: z.string().optional(),
});

export const WorkspaceJailSchema = z.object({
  enabled: z.boolean().default(false),
  action: z.enum(['block', 'warn']).default('block'),
  allow_reads_outside: z.boolean().default(false),
  allow_agent_dirs: z.boolean().default(true),
  allowed_paths: z.array(z.string().min(1)).default([]),
});

export const OutputScannerSchema = z.object({
  enabled: z.boolean().default(true),
  scan_secrets: z.boolean().default(true),
  scan_prompt_injection: z.boolean().default(true),
  inject_warning: z.boolean().default(true),
  severity: z.enum(['warn', 'critical']).default('warn'),
  ignore_paths: z.array(z.string().min(1)).default([]),
});

export const ContextAdvisorSchema = z.object({
  enabled: z.boolean().default(true),
  warn_tokens: z.number().int().min(1000).default(140000),
  critical_tokens: z.number().int().min(2000).default(200000),
  cooldown_tokens: z.number().int().min(1000).default(40000),
  fallback_warn_calls: z.number().int().min(5).default(80),
});

export const HookGuardConfigSchema = z.object({
  version: z.literal(1).default(1),
  extends: z.union([z.string().min(1), z.array(z.string().min(1))]).optional(),
  mode: z.enum(['enforce', 'audit']).default('enforce'),
  retention_days: z.number().int().min(1).max(3650).optional(),
  presets: z
    .array(z.enum(['recommended', 'autonomous', 'database-safe', 'cloud-safe', 'mcp-safe']))
    .default(['recommended']),
  rules: z.array(RuleSchema).default([]),
  loop_detection: LoopDetectionSchema.default({}),
  budget: BudgetSchema.default({}),
  concurrency_guard: ConcurrencyGuardSchema.default({}),
  bloat_detection: BloatDetectionSchema.default({}),
  secret_dlp: SecretDlpSchema.default({}),
  token_misuse: TokenMisuseSchema.default({}),
  workspace_jail: WorkspaceJailSchema.default({}),
  output_scanner: OutputScannerSchema.default({}),
  context_advisor: ContextAdvisorSchema.default({}),
  notifications: NotificationsSchema.default({}),
  ui: UiConfigSchema.default({}),
});

export type RuleTarget = z.infer<typeof RuleTargetSchema>;
export type RuleAction = z.infer<typeof RuleActionSchema>;
export type RuleConfig = z.infer<typeof RuleSchema>;
export type LoopDetectionConfig = z.infer<typeof LoopDetectionSchema>;
export type BudgetConfig = z.infer<typeof BudgetSchema>;
export type ConcurrencyGuardConfig = z.infer<typeof ConcurrencyGuardSchema>;
export type BloatDetectionConfig = z.infer<typeof BloatDetectionSchema>;
export type SecretDlpConfig = z.infer<typeof SecretDlpSchema>;
export type TokenMisuseConfig = z.infer<typeof TokenMisuseSchema>;
export type WorkspaceJailConfig = z.infer<typeof WorkspaceJailSchema>;
export type OutputScannerConfig = z.infer<typeof OutputScannerSchema>;
export type ContextAdvisorConfig = z.infer<typeof ContextAdvisorSchema>;
export type NotificationsConfig = z.infer<typeof NotificationsSchema>;
export type UiConfig = z.infer<typeof UiConfigSchema>;
export type HookGuardConfig = z.infer<typeof HookGuardConfigSchema>;

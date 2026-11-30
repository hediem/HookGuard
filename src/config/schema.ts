import { z } from 'zod';

export const RuleTargetSchema = z.enum(['command', 'file_read', 'file_write', 'any']);
export const RuleActionSchema = z.enum(['block', 'warn', 'allow']);

export const RuleMatchSchema = z
  .object({
    regex: z.string().min(1).optional(),
    prefix: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    glob: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    case_sensitive: z.boolean().default(false),
  })
  .superRefine((m, ctx) => {
    if (!m.regex && !m.prefix && !m.glob) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Rule match must specify at least one of regex, prefix, or glob',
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
  });

export const RuleSchema = z.object({
  id: z.string().min(1),
  description: z.string().optional(),
  enabled: z.boolean().default(true),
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
  file_thrash_threshold: z.number().int().min(2).default(6),
  file_thrash_window_seconds: z.number().int().min(10).default(120),
  action: z.enum(['block', 'warn']).default('block'),
});

export const BudgetEstimationSchema = z.object({
  chars_per_token: z.number().positive().default(4),
  base_step_input_tokens: z.number().nonnegative().default(1500),
  default_input_cost_per_1m: z.number().nonnegative().default(3.0),
  default_output_cost_per_1m: z.number().nonnegative().default(15.0),
});

export const BudgetSchema = z.object({
  enabled: z.boolean().default(true),
  session_limit_usd: z.number().positive().default(5.0),
  warn_at_percent: z.number().min(1).max(100).default(80),
  block_at_percent: z.number().min(1).max(200).default(100),
  on_exceed: z.enum(['block', 'warn']).default('block'),
  estimation: BudgetEstimationSchema.default({}),
});

export const UiConfigSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(1024).max(65535).default(4317),
});

export const HookGuardConfigSchema = z.object({
  version: z.literal(1).default(1),
  mode: z.enum(['enforce', 'audit']).default('enforce'),
  presets: z.array(z.enum(['recommended'])).default(['recommended']),
  rules: z.array(RuleSchema).default([]),
  loop_detection: LoopDetectionSchema.default({}),
  budget: BudgetSchema.default({}),
  ui: UiConfigSchema.default({}),
});

export type RuleTarget = z.infer<typeof RuleTargetSchema>;
export type RuleAction = z.infer<typeof RuleActionSchema>;
export type RuleConfig = z.infer<typeof RuleSchema>;
export type LoopDetectionConfig = z.infer<typeof LoopDetectionSchema>;
export type BudgetConfig = z.infer<typeof BudgetSchema>;
export type UiConfig = z.infer<typeof UiConfigSchema>;
export type HookGuardConfig = z.infer<typeof HookGuardConfigSchema>;

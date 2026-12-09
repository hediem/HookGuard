import fs from 'node:fs';
import { sanitizeSessionTitle } from '../adapters/types.js';
import type { BudgetConfig } from '../config/schema.js';
import type { TokenCostEstimate } from './budget.js';

export interface UsageWatermark {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface ExactUsageDeltaResult {
  delta: TokenCostEstimate;
  watermark: UsageWatermark;
  hasUsage: boolean;
}

const MAX_READ_BYTES = 512 * 1024;
const MAX_TITLE_HEAD_BYTES = 32 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

function readHeadUtf8(filePath: string, maxBytes = MAX_TITLE_HEAD_BYTES): string | undefined {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return undefined;

    if (stat.size <= maxBytes) {
      return fs.readFileSync(filePath, 'utf8');
    }

    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(maxBytes);
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
      return buf.toString('utf8', 0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

function extractUserContentText(content: unknown): string | undefined {
  if (typeof content === 'string') {
    return sanitizeSessionTitle(content);
  }
  if (Array.isArray(content)) {
    for (const part of content) {
      if (!isRecord(part)) continue;
      if (part.type === 'tool_result') continue;
      if (
        (part.type === 'text' || part.type === 'input_text' || part.type === undefined) &&
        typeof part.text === 'string'
      ) {
        const rawText = part.text.trim();
        // Skip Codex/agent boilerplate system blocks when looking for the actual user request
        if (
          rawText.startsWith('<environment_context>') ||
          rawText.startsWith('<INSTRUCTIONS>') ||
          rawText.startsWith('# AGENTS.md')
        ) {
          continue;
        }
        const cleaned = sanitizeSessionTitle(rawText);
        if (cleaned) return cleaned;
      }
    }
  }
  return undefined;
}

/**
 * Extracts a concise human-readable session title from the head of a local agent JSONL
 * transcript (Claude Code summary / first user message, Codex `user_message` / `response_item`,
 * or Cursor/Generic user turn).
 */
export function parseSessionTitleFromJsonl(filePath: string): string | undefined {
  const raw = readHeadUtf8(filePath);
  if (!raw) return undefined;

  const lines = raw.split(/\r?\n/);
  let firstUserPrompt: string | undefined;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) continue;

    let entry: unknown;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(entry)) continue;

    // 1. Explicit summary / title entry (Claude Code `{"type":"summary","summary":"..."}`)
    if (typeof entry.summary === 'string') {
      const summary = sanitizeSessionTitle(entry.summary);
      if (summary) return summary;
    }
    if (typeof entry.title === 'string') {
      const title = sanitizeSessionTitle(entry.title);
      if (title) return title;
    }

    if (firstUserPrompt) continue;

    // 2. Codex CLI `event_msg` -> `user_message`
    if (entry.type === 'event_msg' && isRecord(entry.payload)) {
      if (entry.payload.type === 'user_message' && typeof entry.payload.message === 'string') {
        firstUserPrompt = sanitizeSessionTitle(entry.payload.message);
        continue;
      }
    }

    // 3. Codex CLI `response_item` -> `role: 'user'`
    if (
      entry.type === 'response_item' &&
      isRecord(entry.payload) &&
      entry.payload.role === 'user'
    ) {
      firstUserPrompt = extractUserContentText(entry.payload.content);
      continue;
    }

    // 4. Claude Code / Cursor / Generic user message (`type: 'user'` or `message.role === 'user'`)
    const msg = isRecord(entry.message) ? entry.message : undefined;
    if (entry.type === 'user' || entry.role === 'user' || (msg && msg.role === 'user')) {
      const content = msg ? msg.content : entry.content;
      firstUserPrompt = extractUserContentText(content);
    }
  }

  return firstUserPrompt;
}

function readTailUtf8(filePath: string, maxBytes = MAX_READ_BYTES): string | undefined {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return undefined;

    if (stat.size <= maxBytes) {
      return fs.readFileSync(filePath, 'utf8');
    }

    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(maxBytes);
      const start = stat.size - maxBytes;
      fs.readSync(fd, buf, 0, maxBytes, start);
      const text = buf.toString('utf8');
      const firstNewline = text.indexOf('\n');
      return firstNewline >= 0 ? text.slice(firstNewline + 1) : text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/**
 * Parses exact token usage from local agent JSONL session transcripts:
 * - Codex CLI (`event_msg` -> `token_count` -> `total_token_usage`, cumulative)
 * - Claude Code (`message.usage` / `usage`, per-turn summed across transcript)
 * - Cursor / Generic (`usage` / `token_usage`)
 */
export function parseSessionUsageFromJsonl(filePath: string): UsageWatermark | undefined {
  const raw = readTailUtf8(filePath);
  if (!raw) return undefined;

  const lines = raw.split(/\r?\n/);

  let latestCumulative: UsageWatermark | undefined;
  let summedInput = 0;
  let summedCached = 0;
  let summedOutput = 0;
  let summedReasoning = 0;
  let foundPerTurn = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('{')) continue;

    let entry: unknown;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(entry)) continue;

    // 1. Codex CLI cumulative token_count event
    if (entry.type === 'event_msg' && isRecord(entry.payload)) {
      const payload = entry.payload;
      if (payload.type === 'token_count' && isRecord(payload.info)) {
        const total = isRecord(payload.info.total_token_usage)
          ? payload.info.total_token_usage
          : undefined;
        if (total) {
          const totalInput = num(total.input_tokens);
          const cached = num(total.cached_input_tokens);
          // In Codex/OpenAI accounting, cached_input_tokens is a subset of input_tokens
          const uncachedInput = Math.max(0, totalInput - cached);
          latestCumulative = {
            inputTokens: uncachedInput,
            cachedInputTokens: cached,
            outputTokens: num(total.output_tokens),
            reasoningOutputTokens: num(total.reasoning_output_tokens),
          };
          continue;
        }
      }
    }

    // 2. Claude Code / Cursor / Generic usage objects
    const msg = isRecord(entry.message) ? entry.message : undefined;
    const usage =
      (msg && isRecord(msg.usage) ? msg.usage : undefined) ??
      (isRecord(entry.usage) ? entry.usage : undefined) ??
      (isRecord(entry.token_usage) ? entry.token_usage : undefined);

    if (usage) {
      const inTok = num(usage.input_tokens) + num(usage.cache_creation_input_tokens);
      const cachedTok = num(usage.cache_read_input_tokens) + num(usage.cached_input_tokens);
      const outTok = num(usage.output_tokens);
      const reasonTok = num(usage.reasoning_output_tokens) + num(usage.reasoning_tokens);

      if (inTok > 0 || cachedTok > 0 || outTok > 0) {
        foundPerTurn = true;
        summedInput += inTok;
        summedCached += cachedTok;
        summedOutput += outTok;
        summedReasoning += reasonTok;
      }
    }
  }

  if (latestCumulative) {
    return latestCumulative;
  }

  if (foundPerTurn) {
    return {
      inputTokens: summedInput,
      cachedInputTokens: summedCached,
      outputTokens: summedOutput,
      reasoningOutputTokens: summedReasoning,
    };
  }

  return undefined;
}

/**
 * Computes the incremental token/cost delta between the latest cumulative transcript
 * snapshot and the previously recorded watermark, preventing double-counting on
 * resumed or repeated hook calls.
 */
export function computeExactUsageDelta(
  current: UsageWatermark,
  previous: UsageWatermark | undefined,
  config: BudgetConfig,
): ExactUsageDeltaResult {
  const prev: UsageWatermark = previous ?? {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };

  const deltaInput = Math.max(0, current.inputTokens - prev.inputTokens);
  const deltaCached = Math.max(0, current.cachedInputTokens - prev.cachedInputTokens);
  const deltaOutput = Math.max(0, current.outputTokens - prev.outputTokens);

  const {
    default_input_cost_per_1m: inputRate,
    cached_input_cost_per_1m: cachedRate,
    default_output_cost_per_1m: outputRate,
  } = config.estimation;

  const costUsd =
    (deltaInput / 1_000_000) * inputRate +
    (deltaCached / 1_000_000) * cachedRate +
    (deltaOutput / 1_000_000) * outputRate;

  const nextWatermark: UsageWatermark = {
    inputTokens: Math.max(prev.inputTokens, current.inputTokens),
    cachedInputTokens: Math.max(prev.cachedInputTokens, current.cachedInputTokens),
    outputTokens: Math.max(prev.outputTokens, current.outputTokens),
    reasoningOutputTokens: Math.max(prev.reasoningOutputTokens, current.reasoningOutputTokens),
  };

  return {
    delta: {
      inputTokens: deltaInput,
      cachedInputTokens: deltaCached,
      outputTokens: deltaOutput,
      costUsd: Number(costUsd.toFixed(6)),
    },
    watermark: nextWatermark,
    hasUsage: deltaInput > 0 || deltaCached > 0 || deltaOutput > 0,
  };
}

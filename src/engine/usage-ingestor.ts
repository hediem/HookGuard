import fs from 'node:fs';
import path from 'node:path';
import { sanitizeSessionTitle } from '../adapters/types.js';
import type { BudgetConfig } from '../config/schema.js';
import type { TokenCostEstimate } from './budget.js';

export interface UsageAnchorSums {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface UsageWatermark {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  anchorOffset?: number;
  anchorSnippet?: string;
  anchorSums?: UsageAnchorSums;
}

export interface ExactUsageDeltaResult {
  delta: TokenCostEstimate;
  watermark: UsageWatermark;
  hasUsage: boolean;
}

export interface ActiveContextSnapshot {
  activeContextTokens: number;
  hasContextUsage: boolean;
  compactMarkerDetected: boolean;
  compactMarkerCount: number;
  latestCompactMarker?: string;
  compactedSinceLastTurn: boolean;
}

const MAX_READ_BYTES = 4 * 1024 * 1024;
const MAX_CONTEXT_TAIL_BYTES = 256 * 1024;
const MAX_TITLE_HEAD_BYTES = 32 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

function resolveFastTranscriptPath(filePath: string): string {
  if (/transcript_full\.jsonl$/i.test(filePath)) {
    const compactCandidate = path.join(path.dirname(filePath), 'transcript.jsonl');
    try {
      if (fs.existsSync(compactCandidate)) {
        return compactCandidate;
      }
    } catch {
      // fall through to original path
    }
  }
  return filePath;
}

function readHeadUtf8(filePath: string, maxBytes = MAX_TITLE_HEAD_BYTES): string | undefined {
  const resolvedPath = resolveFastTranscriptPath(filePath);
  try {
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile() || stat.size === 0) return undefined;

    if (stat.size <= maxBytes) {
      return fs.readFileSync(resolvedPath, 'utf8');
    }

    const fd = fs.openSync(resolvedPath, 'r');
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

    // 4. Antigravity USER_INPUT (`type: 'USER_INPUT'`, `content: '<USER_REQUEST>...'`)
    if (entry.type === 'USER_INPUT' && typeof entry.content === 'string') {
      firstUserPrompt = extractUserContentText(entry.content);
      continue;
    }

    // 5. Claude Code / Cursor / Generic user message (`type: 'user'` or `message.role === 'user'`)
    const msg = isRecord(entry.message) ? entry.message : undefined;
    if (entry.type === 'user' || entry.role === 'user' || (msg && msg.role === 'user')) {
      const content = msg ? msg.content : entry.content;
      firstUserPrompt = extractUserContentText(content);
    }
  }

  return firstUserPrompt;
}

function readTailUtf8(filePath: string, maxBytes = MAX_READ_BYTES): string | undefined {
  const resolvedPath = resolveFastTranscriptPath(filePath);
  try {
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile() || stat.size === 0) return undefined;

    if (stat.size <= maxBytes) {
      return fs.readFileSync(resolvedPath, 'utf8');
    }

    const fd = fs.openSync(resolvedPath, 'r');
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

const ANCHOR_SAFETY_WINDOW_BYTES = 64 * 1024;
const STREAM_CHUNK_BYTES = 256 * 1024;
const ANCHOR_SNIPPET_BYTES = 64;

function hasPotentialUsageTokens(line: string): boolean {
  return (
    line.includes('"input_tokens"') ||
    line.includes('"cache_read_tokens"') ||
    line.includes('"output_tokens"') ||
    line.includes('"usage"') ||
    line.includes('"token_usage"') ||
    line.includes('"total_token_usage"')
  );
}

interface ParsedLineUsage {
  cumulative?: UsageWatermark;
  perTurn?: UsageAnchorSums;
}

function extractEntryUsage(line: string): ParsedLineUsage | undefined {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('{') || !hasPotentialUsageTokens(trimmed)) {
    return undefined;
  }

  let entry: unknown;
  try {
    entry = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!isRecord(entry)) return undefined;

  // 1. Antigravity per-step PLANNER_RESPONSE and /compact CHECKPOINT summarization calls
  if (entry.type === 'PLANNER_RESPONSE' || entry.type === 'CHECKPOINT') {
    const inTok = num(entry.input_tokens);
    const cachedTok = num(entry.cache_read_tokens);
    const outTok = num(entry.output_tokens);
    const reasonTok = num(entry.reasoning_output_tokens) + num(entry.reasoning_tokens);
    if (inTok > 0 || cachedTok > 0 || outTok > 0) {
      return {
        perTurn: {
          inputTokens: inTok,
          cachedInputTokens: cachedTok,
          outputTokens: outTok,
          reasoningOutputTokens: reasonTok,
        },
      };
    }
    return undefined;
  }

  // 2. Codex CLI cumulative token_count event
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
        return {
          cumulative: {
            inputTokens: uncachedInput,
            cachedInputTokens: cached,
            outputTokens: num(total.output_tokens),
            reasoningOutputTokens: num(total.reasoning_output_tokens),
          },
        };
      }
    }
  }

  // 3. Claude Code / Cursor / Generic usage objects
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
      return {
        perTurn: {
          inputTokens: inTok,
          cachedInputTokens: cachedTok,
          outputTokens: outTok,
          reasoningOutputTokens: reasonTok,
        },
      };
    }
  }

  return undefined;
}

/**
 * Parses exact token usage from local agent JSONL session transcripts:
 * - Antigravity (`type === 'PLANNER_RESPONSE' | 'CHECKPOINT'`, per-step `input_tokens`, `cache_read_tokens`, `output_tokens`)
 * - Codex CLI (`event_msg` -> `token_count` -> `total_token_usage`, cumulative)
 * - Claude Code (`message.usage` / `usage`, per-turn summed across transcript)
 * - Cursor / Generic (`usage` / `token_usage`)
 *
 * Streams arbitrarily large transcripts (10MB+) without any 4MB truncation cliff, and uses
 * a verified byte-offset bookmark (`prevWatermark.anchorOffset`) so steady-state PostToolUse
 * calls only parse the last <=64KB in <1ms.
 */
export function parseSessionUsageFromJsonl(
  filePath: string,
  prevWatermark?: UsageWatermark,
): UsageWatermark | undefined {
  const resolvedPath = resolveFastTranscriptPath(filePath);
  let fd: number | undefined;
  try {
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile() || stat.size === 0) return undefined;

    fd = fs.openSync(resolvedPath, 'r');

    let startOffset = 0;
    let summedInput = 0;
    let summedCached = 0;
    let summedOutput = 0;
    let summedReasoning = 0;
    let foundPerTurn = false;

    // Verify incremental bookmark if available so we skip re-parsing immutable prefix bytes
    if (
      prevWatermark &&
      typeof prevWatermark.anchorOffset === 'number' &&
      prevWatermark.anchorOffset > 0 &&
      typeof prevWatermark.anchorSnippet === 'string' &&
      prevWatermark.anchorSnippet.length > 0 &&
      prevWatermark.anchorSums &&
      stat.size >= prevWatermark.anchorOffset + Buffer.byteLength(prevWatermark.anchorSnippet, 'utf8')
    ) {
      const expectedLen = Buffer.byteLength(prevWatermark.anchorSnippet, 'utf8');
      const checkBuf = Buffer.alloc(expectedLen);
      const readLen = fs.readSync(fd, checkBuf, 0, expectedLen, prevWatermark.anchorOffset);
      if (readLen === expectedLen && checkBuf.toString('utf8') === prevWatermark.anchorSnippet) {
        startOffset = prevWatermark.anchorOffset;
        summedInput = prevWatermark.anchorSums.inputTokens;
        summedCached = prevWatermark.anchorSums.cachedInputTokens;
        summedOutput = prevWatermark.anchorSums.outputTokens;
        summedReasoning = prevWatermark.anchorSums.reasoningOutputTokens;
        foundPerTurn =
          summedInput > 0 || summedCached > 0 || summedOutput > 0 || summedReasoning > 0;
      }
    }

    const targetAnchorBoundary =
      stat.size > ANCHOR_SAFETY_WINDOW_BYTES * 2
        ? stat.size - ANCHOR_SAFETY_WINDOW_BYTES
        : 0;

    let latestCumulative: UsageWatermark | undefined;
    let nextAnchorOffset: number | undefined;
    let nextAnchorSnippet: string | undefined;
    let nextAnchorSums: UsageAnchorSums | undefined;

    const chunkBuf = Buffer.alloc(Math.min(STREAM_CHUNK_BYTES, Math.max(4096, stat.size - startOffset)));
    let pos = startOffset;
    let carryBuf = Buffer.alloc(0);
    let lineStartByteOffset = startOffset;

    const processLineBuffer = (lineBuf: Buffer, lineByteStart: number, nextLineByteStart: number) => {
      if (
        targetAnchorBoundary > 0 &&
        nextAnchorOffset === undefined &&
        lineByteStart >= targetAnchorBoundary &&
        stat.size - lineByteStart >= ANCHOR_SNIPPET_BYTES
      ) {
        const snippetSlice = lineBuf.subarray(0, Math.min(lineBuf.length, ANCHOR_SNIPPET_BYTES));
        const snippetStr = snippetSlice.toString('utf8');
        if (snippetStr.length >= 8 && Buffer.byteLength(snippetStr, 'utf8') === snippetSlice.length) {
          nextAnchorOffset = lineByteStart;
          nextAnchorSnippet = snippetStr;
          nextAnchorSums = {
            inputTokens: summedInput,
            cachedInputTokens: summedCached,
            outputTokens: summedOutput,
            reasoningOutputTokens: summedReasoning,
          };
        }
      }

      const lineStr = lineBuf.toString('utf8');
      const parsed = extractEntryUsage(lineStr);
      if (!parsed) {
        lineStartByteOffset = nextLineByteStart;
        return;
      }
      if (parsed.cumulative) {
        latestCumulative = parsed.cumulative;
      } else if (parsed.perTurn) {
        foundPerTurn = true;
        summedInput += parsed.perTurn.inputTokens;
        summedCached += parsed.perTurn.cachedInputTokens;
        summedOutput += parsed.perTurn.outputTokens;
        summedReasoning += parsed.perTurn.reasoningOutputTokens;
      }
      lineStartByteOffset = nextLineByteStart;
    };

    while (pos < stat.size) {
      const toRead = Math.min(chunkBuf.length, stat.size - pos);
      const bytesRead = fs.readSync(fd, chunkBuf, 0, toRead, pos);
      if (bytesRead <= 0) break;

      const slice = chunkBuf.subarray(0, bytesRead);
      const working = carryBuf.length > 0 ? Buffer.concat([carryBuf, slice]) : slice;
      const workingBaseOffset = pos - carryBuf.length;

      let searchFrom = 0;
      let nlIndex = working.indexOf(0x0a, searchFrom);
      while (nlIndex !== -1) {
        const lineBuf = working.subarray(searchFrom, nlIndex);
        const lineByteStart = workingBaseOffset + searchFrom;
        const nextLineByteStart = workingBaseOffset + nlIndex + 1;
        processLineBuffer(lineBuf, lineByteStart, nextLineByteStart);
        searchFrom = nlIndex + 1;
        nlIndex = working.indexOf(0x0a, searchFrom);
      }

      carryBuf =
        searchFrom < working.length ? Buffer.from(working.subarray(searchFrom)) : Buffer.alloc(0);
      pos += bytesRead;
    }

    if (carryBuf.length > 0) {
      processLineBuffer(carryBuf, lineStartByteOffset, stat.size);
    }

    if (latestCumulative) {
      return latestCumulative;
    }

    if (foundPerTurn) {
      const result: UsageWatermark = {
        inputTokens: summedInput,
        cachedInputTokens: summedCached,
        outputTokens: summedOutput,
        reasoningOutputTokens: summedReasoning,
      };
      if (nextAnchorOffset !== undefined && nextAnchorSnippet && nextAnchorSums) {
        result.anchorOffset = nextAnchorOffset;
        result.anchorSnippet = nextAnchorSnippet;
        result.anchorSums = nextAnchorSums;
      } else if (
        startOffset > 0 &&
        prevWatermark?.anchorOffset &&
        prevWatermark.anchorSnippet &&
        prevWatermark.anchorSums
      ) {
        result.anchorOffset = prevWatermark.anchorOffset;
        result.anchorSnippet = prevWatermark.anchorSnippet;
        result.anchorSums = prevWatermark.anchorSums;
      }
      return result;
    }

    return undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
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
    ...(current.anchorOffset !== undefined &&
    current.anchorSnippet &&
    current.anchorSums
      ? {
          anchorOffset: current.anchorOffset,
          anchorSnippet: current.anchorSnippet,
          anchorSums: current.anchorSums,
        }
      : {}),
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

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function buildCompactMarkerKey(entry: Record<string, unknown>, rawLine: string): string {
  const typeTag = typeof entry.type === 'string' ? entry.type : 'compact';
  if (typeof entry.step_index === 'number') {
    return `${typeTag}:step:${entry.step_index}`;
  }
  if (typeof entry.uuid === 'string' && entry.uuid) {
    return `${typeTag}:uuid:${entry.uuid}`;
  }
  if (typeof entry.id === 'string' && entry.id) {
    return `${typeTag}:id:${entry.id}`;
  }
  if (typeof entry.created_at === 'string' && entry.created_at) {
    return `${typeTag}:ts:${entry.created_at}:${fnv1aHex(rawLine)}`;
  }
  if (typeof entry.timestamp === 'string' || typeof entry.timestamp === 'number') {
    return `${typeTag}:ts:${String(entry.timestamp)}:${fnv1aHex(rawLine)}`;
  }
  return `${typeTag}:h:${fnv1aHex(rawLine)}`;
}

function isCompactionMarkerEntry(entry: Record<string, unknown>, seenTurn: boolean): boolean {
  // Antigravity compaction checkpoint
  if (entry.type === 'CHECKPOINT') {
    return true;
  }
  // Claude Code explicit compact_boundary or compaction summary
  if (
    entry.type === 'compact_boundary' ||
    entry.subtype === 'compact_boundary' ||
    entry.isCompactSummary === true
  ) {
    return true;
  }
  if (entry.type === 'summary' && (seenTurn || entry.compact === true)) {
    return true;
  }
  // Codex CLI compaction events
  if (
    entry.type === 'compacted' ||
    entry.type === 'context_compacted' ||
    entry.compacted === true
  ) {
    return true;
  }
  if (entry.type === 'event_msg' && isRecord(entry.payload)) {
    const pType = entry.payload.type;
    if (
      pType === 'compacted' ||
      pType === 'context_compacted' ||
      pType === 'thread_compacted'
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Fast (<2ms) tail reader that extracts the instantaneous active context window size
 * of the latest model turn and detects `/compact` checkpoints across Antigravity,
 * Claude Code, and Codex CLI transcripts.
 */
export function parseActiveContextFromJsonl(
  filePath: string,
  maxBytes = MAX_CONTEXT_TAIL_BYTES,
): ActiveContextSnapshot | undefined {
  const raw = readTailUtf8(filePath, maxBytes);
  if (!raw) return undefined;

  const lines = raw.split(/\r?\n/);
  let activeContextTokens = 0;
  let hasContextUsage = false;
  let compactMarkerDetected = false;
  let compactMarkerCount = 0;
  let latestCompactMarker: string | undefined;
  let compactedSinceLastTurn = false;
  let seenTurn = false;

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

    if (isCompactionMarkerEntry(entry, seenTurn)) {
      compactMarkerDetected = true;
      compactMarkerCount += 1;
      latestCompactMarker = buildCompactMarkerKey(entry, trimmed);
      // After a compaction marker (before the next model call), active context drops to the summary size
      activeContextTokens = num(entry.output_tokens);
      hasContextUsage = true;
      compactedSinceLastTurn = true;
      continue;
    }

    // 1. Antigravity: active context = input_tokens + cache_read_tokens of latest PLANNER_RESPONSE
    if (entry.type === 'PLANNER_RESPONSE') {
      seenTurn = true;
      const ctx = num(entry.input_tokens) + num(entry.cache_read_tokens);
      if (ctx > 0) {
        activeContextTokens = ctx;
        hasContextUsage = true;
        compactedSinceLastTurn = false;
      }
      continue;
    }

    if (entry.type === 'USER_INPUT' || entry.type === 'user' || entry.role === 'user') {
      seenTurn = true;
    }

    // 2. Codex CLI: event_msg -> token_count -> info.last_token_usage
    if (entry.type === 'event_msg' && isRecord(entry.payload)) {
      const payload = entry.payload;
      if (payload.type === 'user_message') {
        seenTurn = true;
        continue;
      }
      if (payload.type === 'token_count' && isRecord(payload.info)) {
        seenTurn = true;
        const last = payload.info.last_token_usage;
        if (typeof last === 'number' && Number.isFinite(last) && last > 0) {
          activeContextTokens = last;
          hasContextUsage = true;
          compactedSinceLastTurn = false;
          continue;
        }
        if (isRecord(last)) {
          const lastIn = num(last.input_tokens);
          const lastCached = num(last.cached_input_tokens);
          const ctx = lastIn >= lastCached ? lastIn : lastIn + lastCached;
          if (ctx > 0) {
            activeContextTokens = ctx;
            hasContextUsage = true;
            compactedSinceLastTurn = false;
            continue;
          }
        }
        const total = isRecord(payload.info.total_token_usage)
          ? payload.info.total_token_usage
          : undefined;
        if (total && !hasContextUsage) {
          const totIn = num(total.input_tokens);
          const totCached = num(total.cached_input_tokens);
          const ctx = totIn >= totCached ? totIn : totIn + totCached;
          if (ctx > 0) {
            activeContextTokens = ctx;
            hasContextUsage = true;
          }
        }
        continue;
      }
    }

    if (entry.type === 'response_item') {
      seenTurn = true;
    }

    // 3. Claude Code / Cursor / Generic: input_tokens + cache_creation_input_tokens + cache_read_input_tokens
    const msg = isRecord(entry.message) ? entry.message : undefined;
    const usage =
      (msg && isRecord(msg.usage) ? msg.usage : undefined) ??
      (isRecord(entry.usage) ? entry.usage : undefined) ??
      (isRecord(entry.token_usage) ? entry.token_usage : undefined);

    if (usage) {
      seenTurn = true;
      const ctx =
        num(usage.input_tokens) +
        num(usage.cache_creation_input_tokens) +
        num(usage.cache_read_input_tokens) +
        num(usage.cached_input_tokens);
      if (ctx > 0) {
        activeContextTokens = ctx;
        hasContextUsage = true;
        compactedSinceLastTurn = false;
      }
    }
  }

  if (!hasContextUsage && !compactMarkerDetected) {
    return undefined;
  }

  return {
    activeContextTokens,
    hasContextUsage,
    compactMarkerDetected,
    compactMarkerCount,
    latestCompactMarker,
    compactedSinceLastTurn,
  };
}

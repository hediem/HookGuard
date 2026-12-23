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

export interface ParseSessionUsageOptions {
  prevWatermark?: UsageWatermark;
  attachTimestampMs?: number;
  maxInitialScanBytes?: number;
}

export interface ParsedSessionUsageResult {
  snapshot: UsageWatermark;
  preAttachBaseline?: UsageWatermark;
}

export const ATTACH_GRACE_MS = 5 * 60 * 1000;
export const MAX_INITIAL_SCAN_BYTES = 64 * 1024 * 1024;

const MAX_READ_BYTES = 4 * 1024 * 1024;
const MAX_CONTEXT_TAIL_BYTES = 256 * 1024;
const MAX_TITLE_HEAD_BYTES = 128 * 1024;
const MAX_STREAM_LINE_BYTES = 8 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9]|LPT[1-9])$/i;

/**
 * Pure lexical guard executed BEFORE any filesystem syscall (`statSync`, `realpathSync`,
 * `openSync`) so crafted `transcript_path` payloads cannot trigger Windows SMB/NTLMv2
 * outbound UNC authentication, hang on Win32 character devices (`CON`, `AUX`, `COM1`,
 * `\\.\*`), read `/dev/*` or `/proc/*`, or inspect non-`.jsonl` files.
 */
function isLexicallySafeTranscriptPath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0') || /[\r\n]/.test(rawPath)) {
    return false;
  }

  // Block UNC shares (`\\server\share`, `//server/share`) and Win32 device namespaces (`\\.\`, `\\?\`, `\\?\UNC\`)
  if (/^(?:\\\\|\/\/)/.test(rawPath)) {
    return false;
  }

  // Block URI schemes (`file://`, `smb://`, `http://`, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]+:\/\//.test(rawPath)) {
    return false;
  }

  // Require an absolute local path and reject NTFS Alternate Data Streams (`file.jsonl:stream`)
  if (process.platform === 'win32') {
    if (!/^[A-Za-z]:[/\\]/.test(rawPath)) {
      return false;
    }
    if (rawPath.indexOf(':', 2) !== -1) {
      return false;
    }
  } else if (!rawPath.startsWith('/')) {
    return false;
  }

  const slashNorm = rawPath.replace(/\\/g, '/');

  // Block `/dev/*` and `/proc/*` virtual/device filesystems across platforms
  if (/^(?:[A-Za-z]:)?\/(?:dev|proc)(?:\/|$)/i.test(slashNorm)) {
    return false;
  }

  // Block Win32 reserved device names (`CON`, `NUL`, `AUX`, `PRN`, `COM1..9`, `LPT1..9`) in any segment
  const segments = slashNorm.split('/');
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) continue;
    if (i === 0 && /^[A-Za-z]:$/.test(seg)) continue;
    const trimmedSeg = seg.replace(/[. ]+$/, '');
    const baseBeforeDot = trimmedSeg.split('.')[0] ?? '';
    if (WINDOWS_RESERVED_DEVICE_RE.test(baseBeforeDot)) {
      return false;
    }
  }

  // Require `.jsonl` extension
  if (!/\.jsonl$/i.test(rawPath)) {
    return false;
  }

  return true;
}

/**
 * Validates and resolves a candidate transcript `.jsonl` path securely:
 * 1. Rejects empty, relative, UNC/network, Win32 device, `/dev/*`, `/proc/*`, and non-`.jsonl`
 *    paths lexically BEFORE issuing any filesystem syscall.
 * 2. Resolves symlinks via `fs.realpathSync` and re-verifies lexical safety + `.jsonl` extension
 *    on the canonical target (blocking `.jsonl` symlinks to `.env`, `.json`, or UNC shares).
 * 3. Verifies `stat.isFile()` so directories, FIFOs, sockets, and device nodes are rejected.
 */
export function resolveSafeTranscriptPath(rawPath: string | null | undefined): string | null {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!isLexicallySafeTranscriptPath(trimmed)) {
    return null;
  }

  let real: string;
  try {
    real = fs.realpathSync(trimmed);
  } catch {
    return null;
  }

  if (!isLexicallySafeTranscriptPath(real)) {
    return null;
  }

  try {
    const stat = fs.statSync(real);
    if (!stat.isFile()) {
      return null;
    }
  } catch {
    return null;
  }

  return real;
}

function normalizeTranscriptComparePath(filePath: string): string {
  const normalized = path.normalize(filePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isAntigravityTranscriptSiblingName(baseName: string): boolean {
  const lower = baseName.toLowerCase();
  return lower === 'transcript.jsonl' || lower === 'transcript_full.jsonl';
}

/**
 * Checks whether an incoming mid-session `transcriptPath` matches the session's already-pinned
 * transcript path. Only exact canonical matches or `transcript.jsonl` <-> `transcript_full.jsonl`
 * siblings inside the exact same directory are permitted.
 */
export function isCompatibleSessionTranscriptPath(
  pinnedTranscriptPath: string,
  candidateTranscriptPath: string,
): boolean {
  const safeCandidate = resolveSafeTranscriptPath(candidateTranscriptPath);
  if (!safeCandidate) {
    return false;
  }

  const trimmedPinned = pinnedTranscriptPath.trim();
  const safePinned = resolveSafeTranscriptPath(trimmedPinned);
  const pinnedRef =
    safePinned ?? (isLexicallySafeTranscriptPath(trimmedPinned) ? trimmedPinned : null);
  if (!pinnedRef) {
    return false;
  }

  const normPinned = normalizeTranscriptComparePath(pinnedRef);
  const normCandidate = normalizeTranscriptComparePath(safeCandidate);
  if (normPinned === normCandidate) {
    return true;
  }

  const pinnedDir = normalizeTranscriptComparePath(path.dirname(pinnedRef));
  const candidateDir = normalizeTranscriptComparePath(path.dirname(safeCandidate));
  if (pinnedDir !== candidateDir) {
    return false;
  }

  return (
    isAntigravityTranscriptSiblingName(path.basename(pinnedRef)) &&
    isAntigravityTranscriptSiblingName(path.basename(safeCandidate))
  );
}

/**
 * Resolves the safe, pinned transcript path to use for a hook invocation:
 * - Rejects any unsafe/non-existent incoming path.
 * - If the session already has a valid `existingPinnedPath`, blocks mid-session redirection
 *   to any foreign file or directory (allowing only same-file or `transcript.jsonl` <-> `transcript_full.jsonl` siblings).
 */
export function resolveEffectiveSessionTranscriptPath(
  incomingTranscriptPath: string | null | undefined,
  existingPinnedPath?: string | null,
): string | undefined {
  if (!incomingTranscriptPath) {
    return undefined;
  }
  const safeIncoming = resolveSafeTranscriptPath(incomingTranscriptPath);
  if (!safeIncoming) {
    return undefined;
  }

  if (existingPinnedPath && existingPinnedPath.trim()) {
    const safePinned = resolveSafeTranscriptPath(existingPinnedPath);
    if (safePinned && !isCompatibleSessionTranscriptPath(safePinned, safeIncoming)) {
      return undefined;
    }
  }

  return safeIncoming;
}

function resolveFastSafeTranscriptPath(filePath: string): string | null {
  const safeBase = resolveSafeTranscriptPath(filePath);
  if (!safeBase) return null;

  if (/transcript_full\.jsonl$/i.test(safeBase)) {
    const compactCandidate = path.join(path.dirname(safeBase), 'transcript.jsonl');
    const safeCompact = resolveSafeTranscriptPath(compactCandidate);
    if (safeCompact) {
      return safeCompact;
    }
  }
  return safeBase;
}

function readHeadUtf8(filePath: string, maxBytes = MAX_TITLE_HEAD_BYTES): string | undefined {
  const resolvedPath = resolveFastSafeTranscriptPath(filePath);
  if (!resolvedPath) return undefined;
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

    // Skip synthetic/meta Claude Code entries when searching for the user's real session title
    if (
      entry.isMeta === true ||
      entry.type === 'file-history-snapshot' ||
      entry.type === 'progress'
    ) {
      continue;
    }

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
  const resolvedPath = resolveFastSafeTranscriptPath(filePath);
  if (!resolvedPath) return undefined;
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

function parseTimestampValueMs(raw: unknown): number | undefined {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return undefined;
    if (raw >= 1e11 && raw <= 1e15) return Math.floor(raw);
    if (raw >= 1e8 && raw < 1e11) return Math.floor(raw * 1000);
    return undefined;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return parseTimestampValueMs(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed >= 1e11 && parsed <= 1e15) {
      return parsed;
    }
  }
  return undefined;
}

function extractEntryTimestampMs(entry: Record<string, unknown>): number | undefined {
  return parseTimestampValueMs(entry.created_at) ?? parseTimestampValueMs(entry.timestamp);
}

function extractEntryUsageFromRecord(entry: Record<string, unknown>): ParsedLineUsage | undefined {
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
 * Parses exact token usage from local agent JSONL session transcripts and optionally computes
 * a single-pass `preAttachBaseline` when attaching to an existing pre-HookGuard conversation:
 * - Antigravity (`type === 'PLANNER_RESPONSE' | 'CHECKPOINT'`, per-step `input_tokens`, `cache_read_tokens`, `output_tokens`)
 * - Codex CLI (`event_msg` -> `token_count` -> `total_token_usage`, cumulative)
 * - Claude Code (`message.usage` / `usage`, per-turn summed across transcript)
 * - Cursor / Generic (`usage` / `token_usage`)
 *
 * Caps cold initial scans at `MAX_INITIAL_SCAN_BYTES` (64MB) to prevent DoS hangs, and uses
 * a verified byte-offset bookmark (`prevWatermark.anchorOffset`) so steady-state PostToolUse
 * calls only parse the last <=64KB in <1ms.
 */
export function parseSessionUsageWithBaselineFromJsonl(
  filePath: string,
  options: ParseSessionUsageOptions = {},
): ParsedSessionUsageResult | undefined {
  const resolvedPath = resolveFastSafeTranscriptPath(filePath);
  if (!resolvedPath) return undefined;

  const { prevWatermark, attachTimestampMs } = options;
  const maxInitialScanBytes =
    typeof options.maxInitialScanBytes === 'number' &&
    Number.isFinite(options.maxInitialScanBytes) &&
    options.maxInitialScanBytes > 0
      ? Math.floor(options.maxInitialScanBytes)
      : MAX_INITIAL_SCAN_BYTES;

  const computeBaseline =
    !prevWatermark &&
    typeof attachTimestampMs === 'number' &&
    Number.isFinite(attachTimestampMs) &&
    attachTimestampMs > 0;
  const attachCutoffMs = computeBaseline ? attachTimestampMs - ATTACH_GRACE_MS : undefined;

  let fd: number | undefined;
  try {
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile() || stat.size === 0) return undefined;

    fd = fs.openSync(resolvedPath, 'r');

    let startOffset = 0;
    let usedVerifiedBookmark = false;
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
        usedVerifiedBookmark = true;
        summedInput = prevWatermark.anchorSums.inputTokens;
        summedCached = prevWatermark.anchorSums.cachedInputTokens;
        summedOutput = prevWatermark.anchorSums.outputTokens;
        summedReasoning = prevWatermark.anchorSums.reasoningOutputTokens;
        foundPerTurn =
          summedInput > 0 || summedCached > 0 || summedOutput > 0 || summedReasoning > 0;
      }
    }

    let skipUntilNewline = false;
    if (!usedVerifiedBookmark && stat.size > maxInitialScanBytes) {
      startOffset = stat.size - maxInitialScanBytes;
      const prevByteBuf = Buffer.alloc(1);
      const prevRead = fs.readSync(fd, prevByteBuf, 0, 1, startOffset - 1);
      skipUntilNewline = !(prevRead === 1 && prevByteBuf[0] === 0x0a);
    }

    const targetAnchorBoundary =
      stat.size - startOffset > ANCHOR_SAFETY_WINDOW_BYTES * 2
        ? stat.size - ANCHOR_SAFETY_WINDOW_BYTES
        : 0;

    let latestCumulative: UsageWatermark | undefined;
    let nextAnchorOffset: number | undefined;
    let nextAnchorSnippet: string | undefined;
    let nextAnchorSums: UsageAnchorSums | undefined;

    let lastSeenTimestampMs: number | undefined;
    let baselinePerTurnInput = 0;
    let baselinePerTurnCached = 0;
    let baselinePerTurnOutput = 0;
    let baselinePerTurnReasoning = 0;
    let foundBaselinePerTurn = false;
    let latestBaselineCumulative: UsageWatermark | undefined;

    const chunkBuf = Buffer.alloc(
      Math.min(STREAM_CHUNK_BYTES, Math.max(4096, stat.size - startOffset)),
    );
    let pos = startOffset;
    let carryBuf = Buffer.alloc(0);
    let carryStartOffset = startOffset;

    const processLineBuffer = (lineBuf: Buffer, lineByteStart: number) => {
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

      const trimmed = lineBuf.toString('utf8').trim();
      if (!trimmed || !trimmed.startsWith('{')) {
        return;
      }

      const hasUsage = hasPotentialUsageTokens(trimmed);
      const maybeHasTimestamp =
        computeBaseline &&
        (hasUsage || trimmed.includes('"created_at"') || trimmed.includes('"timestamp"'));

      if (!hasUsage && !maybeHasTimestamp) {
        return;
      }

      let entry: unknown;
      try {
        entry = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!isRecord(entry)) {
        return;
      }

      if (computeBaseline) {
        const entryTs = extractEntryTimestampMs(entry);
        if (entryTs !== undefined) {
          lastSeenTimestampMs = entryTs;
        }
      }

      if (!hasUsage) {
        return;
      }

      const parsed = extractEntryUsageFromRecord(entry);
      if (!parsed) {
        return;
      }

      const isPreAttach =
        computeBaseline &&
        attachCutoffMs !== undefined &&
        lastSeenTimestampMs !== undefined &&
        lastSeenTimestampMs < attachCutoffMs;

      if (parsed.cumulative) {
        latestCumulative = parsed.cumulative;
        if (isPreAttach) {
          latestBaselineCumulative = parsed.cumulative;
        }
      } else if (parsed.perTurn) {
        foundPerTurn = true;
        summedInput += parsed.perTurn.inputTokens;
        summedCached += parsed.perTurn.cachedInputTokens;
        summedOutput += parsed.perTurn.outputTokens;
        summedReasoning += parsed.perTurn.reasoningOutputTokens;
        if (isPreAttach) {
          foundBaselinePerTurn = true;
          baselinePerTurnInput += parsed.perTurn.inputTokens;
          baselinePerTurnCached += parsed.perTurn.cachedInputTokens;
          baselinePerTurnOutput += parsed.perTurn.outputTokens;
          baselinePerTurnReasoning += parsed.perTurn.reasoningOutputTokens;
        }
      }
    };

    while (pos < stat.size) {
      const toRead = Math.min(chunkBuf.length, stat.size - pos);
      const bytesRead = fs.readSync(fd, chunkBuf, 0, toRead, pos);
      if (bytesRead <= 0) break;

      let activeSlice = chunkBuf.subarray(0, bytesRead);
      let activeSliceOffset = pos;

      if (skipUntilNewline) {
        const firstNl = activeSlice.indexOf(0x0a);
        if (firstNl === -1) {
          pos += bytesRead;
          continue;
        }
        skipUntilNewline = false;
        activeSlice = activeSlice.subarray(firstNl + 1);
        activeSliceOffset = pos + firstNl + 1;
        carryBuf = Buffer.alloc(0);
        carryStartOffset = activeSliceOffset;
        if (activeSlice.length === 0) {
          pos += bytesRead;
          continue;
        }
      }

      const working =
        carryBuf.length > 0 ? Buffer.concat([carryBuf, activeSlice]) : activeSlice;
      const workingBaseOffset = carryBuf.length > 0 ? carryStartOffset : activeSliceOffset;

      let searchFrom = 0;
      let nlIndex = working.indexOf(0x0a, searchFrom);
      while (nlIndex !== -1) {
        const lineBuf = working.subarray(searchFrom, nlIndex);
        const lineByteStart = workingBaseOffset + searchFrom;
        processLineBuffer(lineBuf, lineByteStart);
        searchFrom = nlIndex + 1;
        nlIndex = working.indexOf(0x0a, searchFrom);
      }

      const remLen = working.length - searchFrom;
      if (remLen === 0) {
        carryBuf = Buffer.alloc(0);
        carryStartOffset = pos + bytesRead;
      } else if (remLen > MAX_STREAM_LINE_BYTES) {
        carryBuf = Buffer.alloc(0);
        skipUntilNewline = true;
      } else {
        carryBuf = Buffer.from(working.subarray(searchFrom));
        carryStartOffset = workingBaseOffset + searchFrom;
      }
      pos += bytesRead;
    }

    if (!skipUntilNewline && carryBuf.length > 0) {
      processLineBuffer(carryBuf, carryStartOffset);
    }

    let snapshot: UsageWatermark | undefined;
    if (latestCumulative) {
      snapshot = latestCumulative;
    } else if (foundPerTurn) {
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
        usedVerifiedBookmark &&
        prevWatermark?.anchorOffset &&
        prevWatermark.anchorSnippet &&
        prevWatermark.anchorSums
      ) {
        result.anchorOffset = prevWatermark.anchorOffset;
        result.anchorSnippet = prevWatermark.anchorSnippet;
        result.anchorSums = prevWatermark.anchorSums;
      }
      snapshot = result;
    }

    if (!snapshot) {
      return undefined;
    }

    let preAttachBaseline: UsageWatermark | undefined;
    if (computeBaseline && attachCutoffMs !== undefined) {
      if (lastSeenTimestampMs !== undefined) {
        if (latestCumulative) {
          preAttachBaseline = latestBaselineCumulative;
        } else if (foundBaselinePerTurn) {
          preAttachBaseline = {
            inputTokens: baselinePerTurnInput,
            cachedInputTokens: baselinePerTurnCached,
            outputTokens: baselinePerTurnOutput,
            reasoningOutputTokens: baselinePerTurnReasoning,
          };
        }
      } else if (
        Number.isFinite(stat.birthtimeMs) &&
        stat.birthtimeMs > 0 &&
        stat.birthtimeMs < attachCutoffMs
      ) {
        preAttachBaseline = {
          inputTokens: snapshot.inputTokens,
          cachedInputTokens: snapshot.cachedInputTokens,
          outputTokens: snapshot.outputTokens,
          reasoningOutputTokens: snapshot.reasoningOutputTokens,
        };
      }
    }

    return { snapshot, preAttachBaseline };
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

export function parseSessionUsageFromJsonl(
  filePath: string,
  prevWatermark?: UsageWatermark,
): UsageWatermark | undefined {
  return parseSessionUsageWithBaselineFromJsonl(filePath, { prevWatermark })?.snapshot;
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

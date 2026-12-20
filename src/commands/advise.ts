import { detectAdapter } from '../adapters/detect.js';
import type { AgentType } from '../adapters/types.js';
import { getDefaultConfig } from '../config/defaults.js';
import { loadConfig } from '../config/loader.js';
import type { HookGuardConfig } from '../config/schema.js';
import {
  buildAntigravityPreInvocationResponse,
  buildAntigravitySubagentWrapUpResponse,
  evaluateContextAdvisor,
} from '../engine/context-advisor.js';
import {
  parseActiveContextFromJsonl,
  parseSessionTitleFromJsonl,
  resolveEffectiveSessionTranscriptPath,
} from '../engine/usage-ingestor.js';
import { openDatabase } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';
import { lookupAntigravitySessionInfo } from '../utils/antigravity-titles.js';
import { readStdinJson } from '../utils/stdin.js';

export interface AdviseCommandOptions {
  adapter?: AgentType;
  configPath?: string;
}

export async function processAdvisePayload(
  payload: Record<string, unknown>,
  options: AdviseCommandOptions = {},
): Promise<Record<string, unknown>> {
  // In Antigravity PreInvocation, invocationNum === 0 marks the start of a new user turn
  // (protojson may omit default 0, whereas follow-up calls within a tool loop send 1, 2, ...).
  const rawInv = payload.invocationNum;
  const invocationNum =
    typeof rawInv === 'number' && Number.isFinite(rawInv)
      ? rawInv
      : typeof rawInv === 'string' && rawInv.trim() !== ''
        ? Number(rawInv)
        : 0;

  if (invocationNum !== 0) {
    return {};
  }

  const adapter = detectAdapter(payload, options.adapter);
  const event = adapter.parse(payload, 'pre');

  let config: HookGuardConfig;
  try {
    config = (await loadConfig(event.cwd, options.configPath)).config;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid config';
    process.stderr.write(`[HookGuard] Config error, falling back to defaults: ${message}\n`);
    config = getDefaultConfig();
  }

  const db = openDatabase();
  try {
    const repo = new HookGuardRepository(db);
    const session = repo.getSession(event.sessionId);
    event.transcriptPath = resolveEffectiveSessionTranscriptPath(
      event.transcriptPath,
      session?.transcript_path,
    );
    const snapshot = event.transcriptPath
      ? parseActiveContextFromJsonl(event.transcriptPath)
      : undefined;

    // Brand-new conversation turn before any transcript tokens or tool calls: fast-exit without DB noise
    if (!session && !snapshot) {
      return {};
    }

    if (event.agent === 'antigravity') {
      const agInfo = lookupAntigravitySessionInfo(event.sessionId);
      if (agInfo?.title) {
        event.sessionTitle = agInfo.title;
        event.sessionTitleAuthoritative = true;
      }
      if (agInfo?.isSubagent) {
        event.isSubagent = true;
        event.parentSessionId = agInfo.parentConversationId ?? event.parentSessionId;
      }
    }
    if (!event.sessionTitle && event.transcriptPath && !session?.title) {
      event.sessionTitle = parseSessionTitleFromJsonl(event.transcriptPath);
    }

    const isSubagent = Boolean(
      event.isSubagent ||
        session?.is_subagent ||
        session?.parent_session_id ||
        (event.sessionTitle ?? session?.title ?? '').trim().startsWith('↳'),
    );

    const evalRes = evaluateContextAdvisor({
      config: config.context_advisor,
      snapshot,
      previousActiveTokens: session?.active_context_tokens ?? 0,
      previousCompactCount: session?.compact_count ?? 0,
      previousLastWarnTokens: session?.last_compact_warn_tokens ?? 0,
      previousCompactMarker: session?.last_compact_marker ?? null,
      fallbackStepTokens: 0,
      projectedCallCount: session?.total_calls ?? 0,
      canEmitAdvisory: true,
      isSubagent,
    });

    if (!session && !evalRes.shouldAdvise) {
      return {};
    }

    repo.recordContextAdvisorState({
      sessionId: event.sessionId,
      agent: event.agent,
      cwd: event.cwd,
      title: event.sessionTitle ?? null,
      titleAuthoritative: event.sessionTitleAuthoritative,
      modelName: event.modelName ?? null,
      transcriptPath: event.transcriptPath ?? null,
      isSubagent,
      parentSessionId: event.parentSessionId ?? session?.parent_session_id ?? null,
      budgetLimitUsd: config.budget.session_limit_usd,
      contextState: {
        activeContextTokens: evalRes.activeContextTokens,
        compactCount: evalRes.compactCount,
        lastCompactWarnTokens: evalRes.lastCompactWarnTokens,
        lastCompactMarker: evalRes.lastCompactMarker,
      },
      alert: evalRes.alert,
      now: event.timestamp,
    });

    if (!evalRes.shouldAdvise) {
      return {};
    }

    const warnTokens = evalRes.lastCompactWarnTokens || evalRes.activeContextTokens;
    if (event.agent === 'antigravity' || payload.hookEventName === 'PreInvocation') {
      return isSubagent
        ? buildAntigravitySubagentWrapUpResponse(warnTokens)
        : buildAntigravityPreInvocationResponse(warnTokens, evalRes.isCritical);
    }

    if (event.agent === 'claude-code' && evalRes.advisoryMessage) {
      const hookEventName =
        typeof payload.hook_event_name === 'string' && payload.hook_event_name
          ? payload.hook_event_name
          : 'UserPromptSubmit';
      return {
        hookSpecificOutput: {
          hookEventName,
          additionalContext: evalRes.advisoryMessage,
        },
      };
    }

    return {};
  } finally {
    db.close();
  }
}

export async function runAdviseCommand(options: AdviseCommandOptions = {}): Promise<void> {
  let payload: Record<string, unknown>;
  try {
    payload = await readStdinJson();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid stdin payload';
    process.stderr.write(`[HookGuard] Warning: ${message}\n`);
    process.stdout.write('{}\n');
    return;
  }

  const response = await processAdvisePayload(payload, options);
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

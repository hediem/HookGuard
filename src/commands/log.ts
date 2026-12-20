import { detectAdapter } from '../adapters/detect.js';
import type { AgentType } from '../adapters/types.js';
import { getDefaultConfig } from '../config/defaults.js';
import { loadConfig } from '../config/loader.js';
import type { HookGuardConfig } from '../config/schema.js';
import { estimateEventCost } from '../engine/budget.js';
import { evaluateContextAdvisor } from '../engine/context-advisor.js';
import { computeTargetHash } from '../engine/loop-detector.js';
import { evaluatePostToolOutput } from '../engine/output-scanner.js';
import { evaluateTokenMisuse } from '../engine/token-misuse.js';
import {
  computeExactUsageDelta,
  parseActiveContextFromJsonl,
  parseSessionTitleFromJsonl,
  parseSessionUsageWithBaselineFromJsonl,
  resolveEffectiveSessionTranscriptPath,
  type UsageWatermark,
} from '../engine/usage-ingestor.js';
import { openDatabase } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';
import { lookupAntigravitySessionInfo } from '../utils/antigravity-titles.js';
import { dispatchWebhookNotification } from '../utils/notifier.js';
import { readStdinJson } from '../utils/stdin.js';

export interface LogCommandOptions {
  adapter?: AgentType;
  configPath?: string;
}

export async function runLogCommand(options: LogCommandOptions = {}): Promise<void> {
  let payload: Record<string, unknown>;
  try {
    payload = await readStdinJson();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid stdin payload';
    process.stderr.write(`[HookGuard] Warning: ${message}\n`);
    process.stdout.write('{}\n');
    return;
  }

  const adapter = detectAdapter(payload, options.adapter);
  const event = adapter.parse(payload, 'post');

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
    const existingSession = repo.getSession(event.sessionId);
    event.transcriptPath = resolveEffectiveSessionTranscriptPath(
      event.transcriptPath,
      existingSession?.transcript_path,
    );
    if (
      event.agent === 'antigravity' &&
      (!existingSession || !existingSession.title || existingSession.total_calls <= 3)
    ) {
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
    if (!event.sessionTitle && event.transcriptPath && !existingSession?.title) {
      event.sessionTitle = parseSessionTitleFromJsonl(event.transcriptPath);
    }
    const isSubagent = Boolean(
      event.isSubagent ||
        existingSession?.is_subagent ||
        existingSession?.parent_session_id ||
        (event.sessionTitle ?? existingSession?.title ?? '').trim().startsWith('↳'),
    );
    if (isSubagent) {
      event.isSubagent = true;
    }
    const normalizedHash = computeTargetHash(event.actionType, event.target);
    const rawStepEstimate = estimateEventCost(event, config.budget);
    const postSpikeCheck = evaluateTokenMisuse(
      event,
      rawStepEstimate,
      [],
      0,
      config.token_misuse,
    );
    const outputScan = evaluatePostToolOutput(event, config.output_scanner, config.secret_dlp);
    const webhookAlerts = [...postSpikeCheck.alerts, ...outputScan.alerts];
    const postAlerts = [...webhookAlerts];
    let costEstimate = rawStepEstimate;
    let exactUsage: { watermarkJson: string; replaceSessionTotals?: boolean } | undefined;

    if (config.budget.exact_usage_ingestion && event.transcriptPath) {
      let prevWatermark: UsageWatermark | undefined;
      if (existingSession?.usage_watermark_json) {
        try {
          prevWatermark = JSON.parse(existingSession.usage_watermark_json) as UsageWatermark;
        } catch {
          prevWatermark = undefined;
        }
      }
      const attachTimestampMs = existingSession?.started_at ?? event.timestamp;
      const parsedUsage = parseSessionUsageWithBaselineFromJsonl(event.transcriptPath, {
        prevWatermark,
        attachTimestampMs,
      });
      if (parsedUsage) {
        const deltaResult = computeExactUsageDelta(
          parsedUsage.snapshot,
          prevWatermark ?? parsedUsage.preAttachBaseline,
          config.budget,
        );
        costEstimate = deltaResult.delta;
        exactUsage = {
          watermarkJson: JSON.stringify(deltaResult.watermark),
          replaceSessionTotals: !prevWatermark && existingSession?.usage_source !== 'exact',
        };
      }
    }

    const contextSnapshot = event.transcriptPath
      ? parseActiveContextFromJsonl(event.transcriptPath)
      : undefined;
    const ctxEval = evaluateContextAdvisor({
      config: config.context_advisor,
      snapshot: contextSnapshot,
      previousActiveTokens: existingSession?.active_context_tokens ?? 0,
      previousCompactCount: existingSession?.compact_count ?? 0,
      previousLastWarnTokens: existingSession?.last_compact_warn_tokens ?? 0,
      previousCompactMarker: existingSession?.last_compact_marker ?? null,
      fallbackStepTokens: costEstimate.inputTokens + costEstimate.outputTokens,
      projectedCallCount: existingSession?.total_calls ?? 0,
      // Antigravity delivers non-blocking chat advisories via PreInvocation (hookguard advise)
      canEmitAdvisory: event.agent !== 'antigravity',
      isSubagent,
    });

    if (ctxEval.shouldAdvise && ctxEval.alert) {
      postAlerts.push(ctxEval.alert);
    }

    repo.recordPostToolEvent(
      event,
      normalizedHash,
      costEstimate,
      config.budget.session_limit_usd,
      exactUsage,
      postAlerts,
      {
        activeContextTokens: ctxEval.activeContextTokens,
        compactCount: ctxEval.compactCount,
        lastCompactWarnTokens: ctxEval.lastCompactWarnTokens,
        lastCompactMarker: ctxEval.lastCompactMarker,
      },
    );

    if (webhookAlerts.length > 0) {
      dispatchWebhookNotification(
        event,
        {
          decision: 'warn',
          reason: webhookAlerts[0]?.message,
          matchedRuleId: webhookAlerts[0]?.ruleId,
          alerts: webhookAlerts,
          estimatedInputTokens: costEstimate.inputTokens,
          estimatedCachedTokens: costEstimate.cachedInputTokens,
          estimatedOutputTokens: costEstimate.outputTokens,
          estimatedCostUsd: costEstimate.costUsd,
        },
        config.notifications,
      );
    }

    const advisories = [outputScan.advisoryMessage, ctxEval.advisoryMessage].filter(
      (msg): msg is string => Boolean(msg),
    );
    const response = adapter.formatPostToolResponse(
      advisories.length > 0 ? advisories.join('\n\n') : undefined,
    );
    process.stdout.write(`${JSON.stringify(response)}\n`);
  } finally {
    db.close();
  }
}

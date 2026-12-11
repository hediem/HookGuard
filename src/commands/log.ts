import { detectAdapter } from '../adapters/detect.js';
import type { AgentType } from '../adapters/types.js';
import { getDefaultConfig } from '../config/defaults.js';
import { loadConfig } from '../config/loader.js';
import { estimateEventCost } from '../engine/budget.js';
import { computeTargetHash } from '../engine/loop-detector.js';
import { evaluatePostToolOutput } from '../engine/output-scanner.js';
import { evaluateTokenMisuse } from '../engine/token-misuse.js';
import {
  computeExactUsageDelta,
  parseSessionTitleFromJsonl,
  parseSessionUsageFromJsonl,
  type UsageWatermark,
} from '../engine/usage-ingestor.js';
import { openDatabase } from '../storage/db.js';
import { HookGuardRepository } from '../storage/repository.js';
import { lookupAntigravityConversationTitle } from '../utils/antigravity-titles.js';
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

  let config = getDefaultConfig();
  try {
    config = loadConfig(event.cwd, options.configPath).config;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid config';
    process.stderr.write(`[HookGuard] Config error, falling back to defaults: ${message}\n`);
  }

  const db = openDatabase();
  try {
    const repo = new HookGuardRepository(db);
    const existingSession = repo.getSession(event.sessionId);
    if (event.agent === 'antigravity') {
      const officialTitle = lookupAntigravityConversationTitle(event.sessionId);
      if (officialTitle) {
        event.sessionTitle = officialTitle;
        event.sessionTitleAuthoritative = true;
      }
    }
    if (!event.sessionTitle && event.transcriptPath && !existingSession?.title) {
      event.sessionTitle = parseSessionTitleFromJsonl(event.transcriptPath);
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
    const postAlerts = [...postSpikeCheck.alerts, ...outputScan.alerts];
    let costEstimate = rawStepEstimate;
    let exactUsage: { watermarkJson: string; replaceSessionTotals?: boolean } | undefined;

    if (config.budget.exact_usage_ingestion && event.transcriptPath) {
      const snapshot = parseSessionUsageFromJsonl(event.transcriptPath);
      if (snapshot) {
        let prevWatermark: UsageWatermark | undefined;
        if (existingSession?.usage_watermark_json) {
          try {
            prevWatermark = JSON.parse(existingSession.usage_watermark_json) as UsageWatermark;
          } catch {
            prevWatermark = undefined;
          }
        }
        const deltaResult = computeExactUsageDelta(snapshot, prevWatermark, config.budget);
        costEstimate = deltaResult.delta;
        exactUsage = {
          watermarkJson: JSON.stringify(deltaResult.watermark),
          replaceSessionTotals: !prevWatermark && existingSession?.usage_source !== 'exact',
        };
      }
    }

    repo.recordPostToolEvent(
      event,
      normalizedHash,
      costEstimate,
      config.budget.session_limit_usd,
      exactUsage,
      postAlerts,
    );

    if (postAlerts.length > 0) {
      dispatchWebhookNotification(
        event,
        {
          decision: 'warn',
          reason: postAlerts[0]?.message,
          matchedRuleId: postAlerts[0]?.ruleId,
          alerts: postAlerts,
          estimatedInputTokens: costEstimate.inputTokens,
          estimatedCachedTokens: costEstimate.cachedInputTokens,
          estimatedOutputTokens: costEstimate.outputTokens,
          estimatedCostUsd: costEstimate.costUsd,
        },
        config.notifications,
      );
    }

    const response = adapter.formatPostToolResponse();
    process.stdout.write(`${JSON.stringify(response)}\n`);
  } finally {
    db.close();
  }
}

import { spawn } from 'node:child_process';
import type { EvaluationResult, NormalizedHookEvent } from '../adapters/types.js';
import type { NotificationsConfig } from '../config/schema.js';

export type WebhookProvider = 'slack' | 'discord' | 'telegram' | 'generic';

export function detectWebhookProvider(webhookUrl: string): WebhookProvider {
  const lower = webhookUrl.toLowerCase();
  if (lower.includes('hooks.slack.com')) return 'slack';
  if (lower.includes('discord.com/api/webhooks') || lower.includes('discordapp.com/api/webhooks')) {
    return 'discord';
  }
  if (lower.includes('api.telegram.org')) return 'telegram';
  return 'generic';
}

export function buildWebhookPayload(
  webhookUrl: string,
  event: NormalizedHookEvent,
  result: EvaluationResult,
  config: NotificationsConfig,
): Record<string, unknown> {
  const hasSecretDlp = result.alerts.some((a) => a.type === 'secret_dlp');
  const safeTarget =
    hasSecretDlp && event.actionType === 'shell'
      ? '(redacted shell command containing secret)'
      : event.target.slice(0, 200);

  const summaryText = `[HookGuard ${result.decision.toUpperCase()}] agent=${event.agent} session=${event.sessionId} rule=${result.matchedRuleId ?? 'guard'}\nTarget: ${safeTarget}\nReason: ${result.reason ?? 'Policy triggered'}`;

  const provider = detectWebhookProvider(webhookUrl);
  if (provider === 'slack') {
    return { text: summaryText };
  }
  if (provider === 'discord') {
    return { content: summaryText };
  }
  if (provider === 'telegram') {
    const payload: Record<string, unknown> = { text: summaryText };
    if (config.telegram_chat_id) {
      payload.chat_id = config.telegram_chat_id;
    }
    return payload;
  }

  return {
    source: 'hookguard',
    decision: result.decision,
    matchedRuleId: result.matchedRuleId ?? null,
    reason: result.reason ?? null,
    agent: event.agent,
    sessionId: event.sessionId,
    workspacePath: event.cwd,
    actionType: event.actionType,
    target: safeTarget,
    alerts: result.alerts.map((a) => ({
      type: a.type,
      severity: a.severity,
      ruleId: a.ruleId ?? null,
      title: a.title,
      message: a.message,
    })),
    timestamp: event.timestamp,
  };
}

export async function sendWebhookRequest(
  webhookUrl: string,
  payload: Record<string, unknown>,
  timeoutMs = 3000,
): Promise<boolean> {
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const DETACHED_WORKER_SCRIPT = `
const url = process.env.HOOKGUARD_WEBHOOK_URL;
const body = process.env.HOOKGUARD_WEBHOOK_BODY;
const timeout = Number(process.env.HOOKGUARD_WEBHOOK_TIMEOUT || '3000');
if (url && body) {
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body,
    signal: AbortSignal.timeout(timeout),
  }).catch(() => {});
}
`;

/**
 * Fires a webhook notification in a detached background Node subprocess (`child.unref()`)
 * so `hookguard check` never blocks on network latency (<2ms dispatch overhead).
 */
export function dispatchWebhookNotification(
  event: NormalizedHookEvent,
  result: EvaluationResult,
  config: NotificationsConfig,
): boolean {
  if (!config.enabled || !config.webhook_url) {
    return false;
  }
  if (result.decision !== 'block' && result.decision !== 'warn') {
    return false;
  }
  if (!config.on_decisions.includes(result.decision)) {
    return false;
  }

  try {
    const payload = buildWebhookPayload(config.webhook_url, event, result, config);
    const child = spawn(process.execPath, ['-e', DETACHED_WORKER_SCRIPT], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        HOOKGUARD_WEBHOOK_URL: config.webhook_url,
        HOOKGUARD_WEBHOOK_BODY: JSON.stringify(payload),
        HOOKGUARD_WEBHOOK_TIMEOUT: String(config.timeout_ms),
      },
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

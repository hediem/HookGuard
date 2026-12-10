import type { EvaluationAlert, NormalizedHookEvent } from '../adapters/types.js';
import type { SecretDlpConfig } from '../config/schema.js';
import { globToRegExp } from './rules.js';

export interface SecretDlpFinding {
  detectorId: string;
  label: string;
  redactedMatch: string;
}

export interface SecretDlpCheckResult {
  triggered: boolean;
  decision?: 'block' | 'warn';
  reason?: string;
  alert?: EvaluationAlert;
  finding?: SecretDlpFinding;
}

interface BuiltinDetector {
  id: string;
  label: string;
  regex: RegExp;
}

const BUILTIN_DETECTORS: BuiltinDetector[] = [
  {
    id: 'dlp-private-key-pem',
    label: 'Private key PEM block',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
  },
  {
    id: 'dlp-openai-anthropic-key',
    label: 'OpenAI/Anthropic API key',
    regex: /\bsk-(?:proj-|ant-api\d*-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    id: 'dlp-github-token',
    label: 'GitHub personal access token',
    regex: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/,
  },
  {
    id: 'dlp-aws-access-key',
    label: 'AWS access key ID',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    id: 'dlp-google-api-key',
    label: 'Google API key',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    id: 'dlp-slack-token',
    label: 'Slack API token',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/,
  },
  {
    id: 'dlp-jwt-bearer',
    label: 'JWT / Bearer token',
    regex:
      /(?:\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|\beyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})\b/,
  },
];

const ENTROPY_ASSIGNMENT_REGEX =
  /\b(?:api_?key|secret(?:_?key)?|auth_?token|access_?token|password|passwd|private_?key)\s*[:=]\s*['"]([A-Za-z0-9+/=_-]{20,})['"]/gi;

export function computeShannonEntropy(input: string): number {
  if (!input) return 0;
  const freq = new Map<string, number>();
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = input.length;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function redactSecret(raw: string): string {
  if (raw.length <= 10) return '***';
  return `${raw.slice(0, 6)}...${raw.slice(-4)}`;
}

function isPathIgnored(filePath: string, ignorePaths: string[]): boolean {
  if (!filePath || ignorePaths.length === 0) return false;
  const normalized = filePath.replace(/\\/g, '/');
  const basename = normalized.split('/').pop() ?? normalized;
  for (const pattern of ignorePaths) {
    const re = globToRegExp(pattern, false);
    if (re.test(normalized) || re.test(basename)) {
      return true;
    }
  }
  return false;
}

function isAllowlisted(candidate: string, allowlistPatterns: string[]): boolean {
  for (const pattern of allowlistPatterns) {
    try {
      const re = new RegExp(pattern, 'i');
      if (re.test(candidate)) return true;
    } catch {
      // Ignore invalid regex at runtime
    }
  }
  return false;
}

export function scanTextForSecrets(
  text: string,
  config: SecretDlpConfig,
): SecretDlpFinding | undefined {
  if (!text) return undefined;

  for (const detector of BUILTIN_DETECTORS) {
    const match = detector.regex.exec(text);
    if (match) {
      const raw = match[0];
      if (!isAllowlisted(raw, config.allowlist_patterns)) {
        return {
          detectorId: detector.id,
          label: detector.label,
          redactedMatch: redactSecret(raw),
        };
      }
    }
  }

  if (config.entropy_detection) {
    ENTROPY_ASSIGNMENT_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = ENTROPY_ASSIGNMENT_REGEX.exec(text)) !== null) {
      const value = match[1];
      if (!value || isAllowlisted(value, config.allowlist_patterns)) {
        continue;
      }
      if (computeShannonEntropy(value) >= config.entropy_threshold) {
        return {
          detectorId: 'dlp-high-entropy-secret',
          label: 'High-entropy hardcoded secret',
          redactedMatch: redactSecret(value),
        };
      }
    }
  }

  return undefined;
}

/**
 * Fast (<5ms), zero-dependency Secret / PII DLP scanner on `file_write` content
 * and `shell` command arguments. Redacts detected values so raw secrets are never logged.
 */
export function evaluateSecretDlp(
  event: NormalizedHookEvent,
  config: SecretDlpConfig,
): SecretDlpCheckResult {
  if (!config.enabled) {
    return { triggered: false };
  }

  let textToScan: string | undefined;
  let sourceLabel: string;

  if (event.actionType === 'file_write') {
    if (!config.scan_file_writes || !event.contentPreview) {
      return { triggered: false };
    }
    if (isPathIgnored(event.target, config.ignore_paths)) {
      return { triggered: false };
    }
    textToScan = event.contentPreview;
    sourceLabel = `file write to "${event.target}"`;
  } else if (event.actionType === 'shell') {
    if (!config.scan_shell_commands || !event.target) {
      return { triggered: false };
    }
    textToScan = event.target;
    sourceLabel = 'shell command';
  } else if (event.actionType === 'mcp') {
    if (!config.scan_mcp_calls || !event.contentPreview) {
      return { triggered: false };
    }
    textToScan = event.contentPreview;
    sourceLabel = `MCP tool call "${event.target}"`;
  } else {
    return { triggered: false };
  }

  const finding = scanTextForSecrets(textToScan, config);
  if (!finding) {
    return { triggered: false };
  }

  const reason = `Secret DLP detected ${finding.label} (${finding.redactedMatch}) in ${sourceLabel}. Use environment variables or a secret manager instead of hardcoding secrets.`;

  return {
    triggered: true,
    decision: config.action,
    reason,
    finding,
    alert: {
      type: 'secret_dlp',
      severity: config.action === 'block' ? 'critical' : 'warn',
      ruleId: finding.detectorId,
      title: `Secret DLP: ${finding.label}`,
      message: reason,
      metadata: {
        detectorId: finding.detectorId,
        redacted: finding.redactedMatch,
        actionType: event.actionType,
        target: event.actionType === 'file_write' ? event.target : '(redacted shell command)',
      },
    },
  };
}

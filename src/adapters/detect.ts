import { antigravityAdapter } from './antigravity.js';
import { claudeCodeAdapter } from './claude-code.js';
import { clineAdapter } from './cline.js';
import { codexAdapter } from './codex.js';
import { cursorAdapter } from './cursor.js';
import { geminiCliAdapter } from './gemini-cli.js';
import { genericAdapter } from './generic.js';
import { opencodeAdapter } from './opencode.js';
import type { AgentType, HookAdapter } from './types.js';
import { windsurfAdapter } from './windsurf.js';

const ADAPTERS: Record<AgentType, HookAdapter> = {
  antigravity: antigravityAdapter,
  'claude-code': claudeCodeAdapter,
  cursor: cursorAdapter,
  codex: codexAdapter,
  'gemini-cli': geminiCliAdapter,
  opencode: opencodeAdapter,
  windsurf: windsurfAdapter,
  cline: clineAdapter,
  generic: genericAdapter,
};

export function getAdapterByName(name: AgentType): HookAdapter {
  return ADAPTERS[name];
}

export function detectAdapter(
  payload: Record<string, unknown>,
  explicit?: AgentType,
): HookAdapter {
  if (explicit && explicit in ADAPTERS) {
    return ADAPTERS[explicit];
  }
  if (antigravityAdapter.matches(payload)) {
    return antigravityAdapter;
  }
  if (windsurfAdapter.matches(payload)) {
    return windsurfAdapter;
  }
  if (clineAdapter.matches(payload)) {
    return clineAdapter;
  }
  if (geminiCliAdapter.matches(payload)) {
    return geminiCliAdapter;
  }
  if (opencodeAdapter.matches(payload)) {
    return opencodeAdapter;
  }
  if (cursorAdapter.matches(payload)) {
    return cursorAdapter;
  }
  if (codexAdapter.matches(payload)) {
    return codexAdapter;
  }
  if (claudeCodeAdapter.matches(payload)) {
    return claudeCodeAdapter;
  }
  return genericAdapter;
}

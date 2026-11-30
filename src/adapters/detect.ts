import { antigravityAdapter } from './antigravity.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapter } from './codex.js';
import { cursorAdapter } from './cursor.js';
import { genericAdapter } from './generic.js';
import type { AgentType, HookAdapter } from './types.js';

const ADAPTERS: Record<AgentType, HookAdapter> = {
  antigravity: antigravityAdapter,
  'claude-code': claudeCodeAdapter,
  cursor: cursorAdapter,
  codex: codexAdapter,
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

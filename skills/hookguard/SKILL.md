---
name: hookguard
description: Inspect, dry-run, and troubleshoot HookGuard (<50ms local PreToolUse/PostToolUse guardrail, Secret DLP, loop & token-misuse detector, and SQLite budget controller) across Claude Code, Antigravity, Cursor, Codex CLI, Gemini CLI, OpenCode, Windsurf, and Cline.
---

# HookGuard Agent Skill

Use this skill whenever the user asks to inspect, dry-run, or troubleshoot **HookGuard** (`hookguard-cli`), investigate blocked tool calls or alerts, or understand how to grant one-time exceptions and session extensions.

## Human-Only Operator Commands (Blocked for AI Agents)

**IMPORTANT — Never Execute Directly:**
`hookguard uninstall`, `hookguard init`, `hookguard allow-once`, `hookguard session extend`, `hookguard prune`, `hookguard ui`, and internal lifecycle hook commands (`hookguard check`, `hookguard log`, `hookguard advise`), as well as editing `hookguard.yaml`, agent hook JSON files, `.hookguard/data.db`, or calling the local `127.0.0.1:4317/api/*` endpoints, are actively blocked by HookGuard when invoked by an AI agent.

- **Never** run these commands yourself in a shell tool call, and never attempt to modify `hookguard.yaml` or `.hookguard/` via scripts or `curl`.
- Instead, provide the exact command for the **human user** to run in their own terminal, or ask them to click the corresponding action in `hookguard ui` (`http://127.0.0.1:4317`).

## Prerequisites (For Human Setup)

If `hookguard` (`hookguard-cli` on Node.js >= 22.5) is not yet installed on `PATH`, ask the user to run in their terminal:

```bash
npm install -g hookguard-cli
hookguard doctor
```

## Agent-Safe Read-Only Diagnostic Workflows

AI agents **may** run the following read-only diagnostic commands directly:

### 1. Inspect Telemetry, Health, Blocked Actions & Alerts
```bash
hookguard status
hookguard status --json
hookguard doctor
```

### 2. Dry-Run Rules & Replay Recorded History
Before recommending `hookguard.yaml` rule changes to the user, dry-run candidate commands/paths or replay historical SQLite events:
```bash
hookguard test --cmd "git push --force origin main"
hookguard test --file ".env.example" --action write
hookguard test --replay
```

## Human-Only Operator Workflows (Ask the User to Run)

When a legitimate action is blocked or setup changes are requested, ask the human user to run one of the following in their terminal (or use `hookguard ui`):

### 1. Initialize or Uninstall Hooks (Human Terminal Only)
- Project-level setup (auto-detects installed agents): `hookguard init` (or target a single agent with `hookguard init --agent claude-code|antigravity|cursor|codex|gemini-cli|opencode|windsurf|cline`)
- Global setup across all repositories: `hookguard init --global`
- Clean removal without touching other user settings: `hookguard uninstall` (or `hookguard uninstall --global`)

### 2. One-Time Exceptions, Session Extensions & Maintenance (Human Terminal or `hookguard ui` Only)
Never recommend weakening `hookguard.yaml` for a one-off action. Instead, ask the user to run:
- Grant a 5-minute single-use lease:
  ```bash
  hookguard allow-once --cmd "rm -rf ./dist"
  ```
- Extend an active session's turn or dollar limit without starting a new chat:
  ```bash
  hookguard session extend --calls 100 --budget 5
  ```
- Launch the local live dashboard (`http://127.0.0.1:4317`) or prune old telemetry records:
  ```bash
  hookguard ui
  hookguard prune --days 30
  ```

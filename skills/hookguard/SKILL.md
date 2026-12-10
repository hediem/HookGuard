---
name: hookguard
description: Configure, inspect, dry-run, and troubleshoot HookGuard (<50ms local PreToolUse/PostToolUse guardrail, Secret DLP, loop & token-misuse detector, and SQLite budget controller) across Claude Code, Cursor, Codex CLI, Antigravity, Gemini CLI, OpenCode, Windsurf, and Cline.
---

# HookGuard Agent Skill

Use this skill whenever the user asks to set up, inspect, tune, dry-run, or troubleshoot **HookGuard** (`hookguard-cli`), investigate blocked tool calls or alerts, grant one-time exceptions, or extend session turn/budget caps.

## Prerequisites

Ensure `hookguard` (`hookguard-cli` on Node.js >= 22.5) is installed and on `PATH`:

```bash
npm install -g hookguard-cli
hookguard doctor
```

## Common Workflows

### 1. Initialize or Uninstall Hooks
- Project-level setup: `hookguard init` (or target a single agent with `--agent claude-code|antigravity|cursor|codex|gemini-cli|opencode|windsurf|cline`)
- Global setup across all repositories: `hookguard init --global`
- Clean removal without touching other user settings: `hookguard uninstall` (or `hookguard uninstall --global`)

### 2. Inspect Telemetry, Blocked Actions & Alerts
- Quick terminal or machine-readable summary:
  ```bash
  hookguard status
  hookguard status --json
  ```
- Launch the live SSE local web dashboard (`http://127.0.0.1:4317`):
  ```bash
  hookguard ui
  ```

### 3. Dry-Run Rules & Replay Recorded History
Before recommending changes to `hookguard.yaml`, dry-run candidate commands/paths or replay historical SQLite events:
```bash
hookguard test --cmd "git push --force origin main"
hookguard test --file ".env.example" --action write
hookguard test --replay
```

### 4. One-Time Exceptions & Session Extensions
Never weaken `hookguard.yaml` (nor attempt to edit it directly, as `protect-hookguard-files` blocks agent tampering) for a one-off legitimate action:
- Ask the user to grant a 5-minute single-use lease:
  ```bash
  hookguard allow-once --cmd "rm -rf ./dist"
  ```
- Extend an active session's turn or dollar limit without starting a new chat:
  ```bash
  hookguard session extend --calls 100 --budget 5
  ```
- Prune old SQLite telemetry records:
  ```bash
  hookguard prune --days 30
  ```

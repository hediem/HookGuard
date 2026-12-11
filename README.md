# HookGuard

**Lightweight local guardrail, loop detector, and token budget controller for AI coding agents.**

[![npm version](https://img.shields.io/npm/v/hookguard-cli.svg)](https://www.npmjs.com/package/hookguard-cli)
[![npm downloads](https://img.shields.io/npm/dm/hookguard-cli.svg)](https://www.npmjs.com/package/hookguard-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-indigo.svg)](./LICENSE)
[![Node >= 22.5](https://img.shields.io/badge/Node-%3E%3D22.5-emerald.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/Tests-109%20passing-brightgreen.svg)](#development--contributing)

HookGuard runs locally as a synchronous lifecycle hook (**<50ms overhead**) in front of **8 AI coding agents** — **Claude Code**, **Antigravity**, **Cursor**, **OpenAI Codex CLI**, **Gemini CLI**, **OpenCode**, **Windsurf**, and **Cline / Roo Code**. It stops destructive commands, blocks secret leaks via Secret/PII DLP and canonical `realpath` symlink checks, catches unproductive retry loops before they burn your token budget, and gives you a live SSE local dashboard over SQLite.

![HookGuard Terminal Demo](https://raw.githubusercontent.com/hediem/HookGuard/main/docs/screenshots/demo.gif)

![HookGuard Overview Dashboard](https://raw.githubusercontent.com/hediem/HookGuard/main/docs/screenshots/overview.png)

---

## Why HookGuard?

Developers running autonomous coding agents hit three recurring problems:

1. **Silent Retry Loops & Thrashing:** An agent runs the same failing test command 5+ times without editing a single file, or edits the same file in circles, burning tokens while making zero progress.
2. **Destructive Commands & Secret Leaks:** A stray `rm -rf`, `Remove-Item -Recurse -Force`, `git push --force`, `git reset --hard`, `curl | bash`, or reading/overwriting `.env` and private keys can wipe uncommitted work or expose credentials.
3. **Zero Real-Time Visibility:** No local, unified view of tool calls, blocked actions, loop triggers, or estimated per-session spend across your coding agents.

---

## Supported Agents

| Agent | Project Hook File | Global Hook File | Auto-Detect |
| :--- | :--- | :--- | :---: |
| **Claude Code** | `.claude/settings.json` | `~/.claude/settings.json` | Yes |
| **Antigravity** | `.agents/hooks.json` | `~/.gemini/config/hooks.json` | Yes |
| **Cursor** | `.cursor/hooks.json` | `~/.cursor/hooks.json` | Yes |
| **Codex CLI** | `.codex/hooks.json` | `~/.codex/hooks.json` | Yes |
| **Gemini CLI** | `.gemini/settings.json` | `~/.gemini/settings.json` | Yes |
| **OpenCode** | `.opencode/hooks.json` | `~/.config/opencode/hooks.json` | Yes |
| **Windsurf** | `.windsurf/hooks.json` | `~/.codeium/windsurf/hooks.json` | Yes |
| **Cline / Roo Code** | `.clinerules/hooks/hooks.json` | `~/.cline/hooks.json` | Yes |

---

## Key Features

- **Ultra-Low Overhead (<50ms):** Bundled ESM CLI (~104 KB), zero-dependency hot path, native `node:sqlite` in WAL mode with concurrent write protection, and a lazy-loaded dashboard server (~12–20ms typical check latency).
- **Declarative Security Rules & Team Policy Inheritance (`hookguard.yaml`):** Block or warn on dangerous shell commands (Unix & Windows), sensitive file reads/writes, and **MCP tool calls (`target: mcp` + `args_regex`)** using `regex`, `prefix`, and `glob` matchers. Supports `extends:` for inheriting shared team/org base YAML policies (with cycle detection, rule ID overrides, and optional `locked: true` non-overridable team rules), canonical `realpath` + fail-closed `lstat`/`readlink` dangling symlink resolution, optional **`workspace_jail`** boundary confinement, personal credential store & **data-exfiltration** blocking (`~/.ssh`, `~/.aws`, `~/.kube`, `curl -d @.env`), `/proc/*/environ` & inline interpreter (`node -e` / `python -c`) env-dump blocking, obfuscated/glob `.env` read protection, git history secret-leak blocking (`git show`/`log`/`diff`/`cat-file` + `-S`/`-G` secret searches with credential-rotation alerts), tamper protection for HookGuard config/hook files across all 8 agents, and opt-in `autonomous`, `database-safe`, `cloud-safe`, and `mcp-safe` presets. Allows safe `.env.example` / `.env.sample` / `.env.template` files out of the box and supports `enforce` and `audit` (shadow) modes.
- **Loop, File Thrashing & Behavioral Token-Misuse Detector:** Automatically blocks repeated consecutive or ping-pong shell commands when no files changed in between, rapid repeated edits to the same file, single-step **Token Spikes** (`token_spike`), and **Zero-Progress Token Burn** (`token_misuse` with configurable warning cooldowns) — stopping unproductive token waste synchronously in `<50ms` without penalizing heavy productive coding sessions.
- **Secret / PII DLP & `PostToolUse` Output Scanner (`secret_dlp` & `output_scanner`):** Fast (<5ms), zero-dependency scanner on `file_write` content, `shell` arguments, and `mcp` arguments catching hardcoded OpenAI/Anthropic `sk-` keys, GitHub `ghp_`/`github_pat_` tokens, AWS `AKIA` keys, Google `AIza` keys, Slack `xox` tokens, PEM private keys, JWT/Bearer tokens, and optional high-entropy secrets — plus `PostToolUse` scanning for accidental secret leaks in tool stdout and indirect prompt-injection / steganographic Unicode smuggling.
- **Local SQLite Telemetry, Session/Daily/Project Budget Caps & `Allow-Once` Leases:** Persists sessions, tool calls, and alerts in `~/.hookguard/data.db` with exact JSONL transcript usage ingestion, per-session, **daily (`daily_limit_usd`)**, and **project-wide (`project_limit_usd`)** 80% warning / 100% cap thresholds, live per-session turn/budget extension (`hookguard session extend`), short-lived single-use `hookguard allow-once` leases (so you never have to weaken `hookguard.yaml` for a one-off command), telemetry pruning (`hookguard prune`), and fire-and-forget background webhook notifications (Slack, Discord, Telegram, or JSON).
- **Local Web Dashboard (`hookguard ui`):** Dark-mode React + Tailwind dashboard with live SSE event streaming (`/api/stream`), project/worktree rollups, session/alert search & project/agent filters, one-click `+100 Calls` / `+$5 Budget` session extensions, "+ Block Rule" and "Allow Once (5m)" actions, Markdown/JSON session audit exports, and a live YAML editor with Zod validation.

<details>
<summary><strong>More Dashboard Screenshots (Alerts &amp; Loops, Live YAML Editor)</strong></summary>

#### Alerts & Loop Detection
![HookGuard Alerts and Loop Detection](https://raw.githubusercontent.com/hediem/HookGuard/main/docs/screenshots/alerts.png)

#### Live Rules Editor (`hookguard.yaml` with Zod Validation)
![HookGuard YAML Rules Editor](https://raw.githubusercontent.com/hediem/HookGuard/main/docs/screenshots/rules.png)

</details>

---

## How HookGuard Compares

| Capability | HookGuard | Single-purpose hook scripts |
| :--- | :---: | :---: |
| Multi-agent (8 agents: `Claude Code`, `Antigravity`, `Cursor`, `Codex CLI`, `Gemini CLI`, `OpenCode`, `Windsurf`, `Cline / Roo Code`) | Yes (`npx hookguard-cli init`) | Usually Claude Code only |
| Security guardrails (Unix + Windows + `realpath` symlink + Secret/PII DLP + `database-safe` / `cloud-safe` presets) | Yes | Partial |
| Loop, file-thrashing & anti-bloat detector | Yes | Separate tool |
| Per-session token/cost & turn budget cap (exact JSONL ingestion + 80% warn / 100% cap) | Yes | Separate tool |
| Local SQLite telemetry + Dark-mode SSE Web UI (`hookguard ui`) + Audit Export | Yes | CLI-only |
| Rule dry-run & history replay (`hookguard test --replay`) + `hookguard doctor` | Yes | None |
| Zero native C++ build dependencies (`node:sqlite`) | Yes | Varies |

---

## Quick Start

### Requirements

- **Node.js >= 22.5** (uses built-in `node:sqlite` — no `node-gyp` / C++ compilation required)
- `pnpm` (for building from source)

### Install via npm (Zero-Friction)

```bash
npm install -g hookguard-cli
hookguard init
hookguard doctor
```

Or run directly with `npx`:

```bash
npx hookguard-cli init
```

### Install as a Claude Code Plugin or Agent Skill

HookGuard also ships a native **Claude Code Plugin** manifest (`.claude-plugin/plugin.json` + `hooks/hooks.json`) and an **Agent Skill** (`skills/hookguard/SKILL.md`):

```bash
# Install the HookGuard Agent Skill (Claude Code, Codex, Cursor, Gemini CLI, OpenCode)
npx skills add hediem/HookGuard

# Or load locally as a Claude Code plugin after installing hookguard-cli
claude --plugin-dir ./HookGuard
```

### Install & Build from Source

```bash
git clone https://github.com/hediem/HookGuard.git
cd HookGuard
pnpm install
pnpm --dir web install
pnpm build
npm link
```

### Initialize in Your Project

```bash
hookguard init
```

This creates `hookguard.yaml` in your project root and safely merges HookGuard hooks into `.claude/settings.json`, `.agents/hooks.json`, `.cursor/hooks.json`, and `.codex/hooks.json` without overwriting existing hooks.

Target a single agent or install globally:
```bash
hookguard init --agent claude-code
hookguard init --agent antigravity
hookguard init --agent cursor
hookguard init --agent codex
hookguard init --global
```

### Agent-Specific Setup Notes

Make sure `hookguard` is available on your `PATH` (via `npm link` / global install) and **start a new agent session** after running `hookguard init` so the agent reloads its hook configuration.

- **Claude Code:** Reads `.claude/settings.json` (project) or `~/.claude/settings.json` (global). Intercepts `Bash`, `Read`, `Edit`, `Write`, and MCP tool calls via `PreToolUse` / `PostToolUse`.
- **Antigravity:** Reads `.agents/hooks.json` at the workspace root or `~/.gemini/config/hooks.json` (global). Intercepts `run_command`, `read_file`, `edit_file`, `write_file`, and all other tools via `PreToolUse` / `PostToolUse`. Maps `warn` to `force_ask` so Auto-Run / Always-Allow cache never silently bypasses warnings.
- **Cursor:** Reads `.cursor/hooks.json` (project) or `~/.cursor/hooks.json` (global). Intercepts `beforeShellExecution`, `beforeReadFile`, `afterShellExecution`, and `afterFileEdit`.
- **OpenAI Codex CLI:** Reads `.codex/hooks.json` (project) or `~/.codex/hooks.json` (global).
  1. Enable hooks in `~/.codex/config.toml` (or `%USERPROFILE%\.codex\config.toml` on Windows):
     ```toml
     [features]
     hooks = true
     ```
  2. Trust the project directory when prompted by Codex so project-level `.codex/hooks.json` is allowed to run.
  3. Note that Codex `PreToolUse` intercepts **`Bash`**, **`apply_patch`**, and **MCP** tool calls (Codex's built-in read-only file viewer does not invoke `PreToolUse`).

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `hookguard init` | Generate `hookguard.yaml` and register hooks for supported agents (`--global` auto-detects installed agents) |
| `hookguard uninstall` | Cleanly remove HookGuard hooks from agent configuration files (`--global` / `--remove-config` supported) |
| `hookguard check` | `PreToolUse` hook handler — reads JSON from `stdin`, evaluates rules/loops/budget, writes JSON decision to `stdout` |
| `hookguard log` | `PostToolUse` hook handler — correlates execution result/errors and updates session cost in SQLite |
| `hookguard status` | Print a terminal summary of recent sessions, blocked calls, loops, spend, and latency (`--json` supported) |
| `hookguard doctor` | Verify Node.js runtime, PATH, agent hook registrations, `hookguard.yaml` validity, SQLite health, and run a synthetic self-test (`--json` supported) |
| `hookguard test` | Dry-run rules against `--cmd`, `--file` (`--action read\|write`), `--mcp` (`--args '<json>'`), or `--replay` recorded SQLite events |
| `hookguard allow-once` | Grant a short-lived single-use lease (`--cmd` / `--file` / `--mcp`, default `--ttl 300`) so a blocked action can run once without modifying `hookguard.yaml` |
| `hookguard session extend` | Extend an active or capped session's turn/budget allowance (`--calls 100`, `--budget 5`) without restarting the chat |
| `hookguard prune` | Delete SQLite telemetry sessions, events, alerts, and expired leases older than `--days` (default `30`) |
| `hookguard ui` | Launch the local web dashboard at `http://127.0.0.1:4317` |

### Testing Hooks Manually

**Claude Code:**
```bash
echo '{"session_id":"demo-1","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"rm -rf ./dist"}}' | hookguard check
```

**Antigravity:**
```bash
echo '{"conversationId":"demo-2","hookEventName":"PreToolUse","toolCall":{"id":"c1","name":"run_command","args":{"CommandLine":"git push --force origin main"}}}' | hookguard check
```

**Cursor:**
```bash
echo '{"conversation_id":"demo-3","hook_event_name":"beforeShellExecution","command":"git reset --hard HEAD~1"}' | hookguard check
```

**Codex CLI:**
```bash
echo '{"thread_id":"demo-4","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/app"}}' | hookguard check --adapter codex
```

**Sample `hookguard status` output:**
```text
HookGuard Status
================
Mode:       enforce
Config:     ~/projects/acme-api/hookguard.yaml
Database:   ~/.hookguard/data.db

Sessions: 4 | Calls: 95 | Blocked: 5 | Loops: 1 | Est. Spend: $7.5000 | Avg Latency: 12.7ms
```

---

## Configuration (`hookguard.yaml`)

HookGuard searches for `hookguard.yaml` starting from the workspace directory up to the filesystem root, falling back to `~/.hookguard/hookguard.yaml` and built-in defaults. If `hookguard.yaml` has a syntax error, HookGuard logs a warning to `stderr` and falls back to built-in guardrails instead of crashing.

See [hookguard.example.yaml](./hookguard.example.yaml) for a full example.

```yaml
version: 1
mode: enforce # enforce | audit

presets:
  - recommended

rules: []

loop_detection:
  enabled: true
  max_repeated_failures: 3
  max_same_command: 5
  command_window_seconds: 180
  file_thrash_threshold: 6
  file_thrash_window_seconds: 120
  action: block

budget:
  enabled: true
  session_limit_usd: 5.0
  warn_at_percent: 80
  block_at_percent: 100
  on_exceed: block

ui:
  host: "127.0.0.1"
  port: 4317
```

---

## Architecture

```text
Coding Agent (Claude Code / Antigravity / Cursor / Codex CLI)
   │  stdin JSON (PreToolUse / PostToolUse)
   ▼
hookguard CLI (bundled ESM hot path, <50ms)
   ├── Hook Adapter       (auto-detects agent schema & normalizes tool actions)
   ├── Security Engine    (regex, prefix, glob rules + audit/enforce mode)
   ├── Loop Detector      (consecutive & ping-pong commands + file thrashing window)
   ├── Budget Controller  (per-session token/cost estimate, 80% warn / 100% cap)
   └── SQLite WAL Store   (~/.hookguard/data.db)
                                │
                                ▼
                   hookguard ui (Local HTTP API + React SPA)
```

---

## Development & Contributing

```bash
pnpm typecheck                  # TypeScript strict check (CLI/core)
pnpm --dir web exec tsc --noEmit # TypeScript strict check (Dashboard UI)
pnpm build                      # Build CLI bundle + React dashboard
pnpm test                       # Run all 109 unit, storage, concurrency, server, benchmark & E2E tests
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines on adding new agent adapters or rules.

---

## License

[MIT](./LICENSE)

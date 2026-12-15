# HookGuard

**Vendor-neutral cross-agent flight recorder, loop breaker, accidental-footgun guardrail, and FinOps circuit breaker for AI coding agents.**

[![npm version](https://img.shields.io/npm/v/hookguard-cli.svg)](https://www.npmjs.com/package/hookguard-cli)
[![npm downloads](https://img.shields.io/npm/dm/hookguard-cli.svg)](https://www.npmjs.com/package/hookguard-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-indigo.svg)](./LICENSE)
[![Node >= 22.5](https://img.shields.io/badge/Node-%3E%3D22.5-emerald.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/Tests-140%20passing-brightgreen.svg)](#development--contributing)

HookGuard runs locally as a synchronous user-space lifecycle hook (**<50ms engine overhead**, zero-Zod/zero-YAML cached hot path) across **multiple AI coding agents** — **Claude Code**, **Antigravity**, **Cursor**, **OpenAI Codex CLI**, **Gemini CLI**, **OpenCode**, **Windsurf**, and **Cline / Roo Code**. It records a unified SQLite flight log across all your agents, prevents accidental destructive commands and secret commits via Secret/PII DLP and canonical `realpath` symlink checks, breaks failing retry loops and runaway token spend before they drain your budget, advises non-blockingly when heavy active context windows need `/compact`, and provides a hardened local SSE web control center.

![HookGuard Terminal Demo](https://raw.githubusercontent.com/hediem/HookGuard/main/docs/screenshots/demo.gif)

https://github.com/user-attachments/assets/5a20efa4-9153-403f-a22b-6ac67465f1b8



![HookGuard Overview Control Center](./docs/images/overview.png)

---

## Documentation

| Guide | Topics Covered |
| :--- | :--- |
| **[Getting Started](./docs/getting-started.md)** | Quick install, Workspace vs. Global setup, configuring all 8 agents, and `hookguard doctor` verification |
| **[Dashboard Visual Guide](./docs/dashboard-guide.md)** | Tour of `hookguard ui`: 1-click unblocking (`Allow Once (5m)`, `+100 Calls`, `+$5`), `ENFORCE ↔ AUDIT` switch, `SessionDrawer`, Active Context `/compact` badges, and the `? Guide` drawer |
| **[Rules, DLP & Sandbox](./docs/rules-and-sandbox.md)** | Built-in presets, custom regex/prefix/glob/MCP `args_regex` rules, `locked: true` team policies, Secret DLP, `PostToolUse` Output Scanner, Workspace Jail, and `Rule Sandbox` + `History Replay Diff` |
| **[Budgets, Loops & `/compact` Advisor](./docs/budgets-loops-and-context.md)** | Session/daily/project USD caps, exact JSONL token ingestion, loop & zero-progress token-misuse detection, and smart non-blocking `/compact` advisories with auto-reset |
| **[CLI & Architecture Reference](./docs/cli-reference.md)** | Complete reference for all commands, flags, environment variables, and Mermaid system architecture diagram |

---

## Why HookGuard?

Developers running autonomous coding agents hit three recurring problems:

1. **Silent Retry Loops & Thrashing:** An agent runs the same failing test command 5+ times without editing a single file, or edits the same file in circles, burning tokens while making zero progress.
2. **Destructive Commands & Secret Leaks:** A stray `rm -rf`, `Remove-Item -Recurse -Force`, `git push --force`, `git reset --hard`, `curl | bash`, or reading/overwriting `.env` and private keys can wipe uncommitted work or expose credentials.
3. **Zero Real-Time Visibility:** No local, unified view of tool calls, blocked actions, loop triggers, or estimated per-session spend across your coding agents.

---

## Supported Agents

`hookguard init` automatically detects which agents are installed in your workspace or home directory so clean repositories are never polluted with unused agent config folders.

### Tier 1 — First-Class & Deeply Verified

Full lifecycle verification, E2E test coverage, MCP tool interception, and exact local transcript token/context ingestion (where exposed by the host):

| Agent | Project Hook File | Global Hook File | Lifecycle Coverage |
| :--- | :--- | :--- | :--- |
| **Claude Code** | `.claude/settings.json` | `~/.claude/settings.json` | `PreToolUse`, `PostToolUse` + exact JSONL usage & `/compact` advisor |
| **Antigravity** | `.agents/hooks.json` | `~/.gemini/config/hooks.json` | `PreInvocation` (`advise`), `PreToolUse`, `PostToolUse` + exact `PLANNER_RESPONSE` usage |
| **Cursor** | `.cursor/hooks.json` | `~/.cursor/hooks.json` | `beforeShellExecution`, `beforeReadFile`, `beforeMCPExecution`, `afterShellExecution`, `afterFileEdit`, `afterMCPExecution` |
| **Codex CLI** | `.codex/hooks.json` | `~/.codex/hooks.json` | `PreToolUse`, `PostToolUse` (`Bash`, `apply_patch`, MCP) + exact JSONL usage |

### Tier 2 — Community / Lifecycle Compatible

Adapter-compatible via each agent's documented JSON hook protocol:

| Agent | Project Hook File | Global Hook File | Lifecycle Events Wired |
| :--- | :--- | :--- | :--- |
| **Gemini CLI** | `.gemini/settings.json` | `~/.gemini/settings.json` | `BeforeTool`, `AfterTool` |
| **OpenCode** | `.opencode/hooks.json` | `~/.config/opencode/hooks.json` | `tool.execute.before`, `tool.execute.after` |
| **Windsurf** | `.windsurf/hooks.json` | `~/.codeium/windsurf/hooks.json` | `pre_run_command`, `pre_read_code`, `pre_write_code`, `post_run_command`, `post_write_code` |
| **Cline / Roo Code** | `.clinerules/hooks/hooks.json` | `~/.cline/hooks.json` | `PreToolUse`, `PostToolUse` |

---

## Security Model & OS Sandboxing

HookGuard operates as a **user-space lifecycle hook** designed to stop **accidental destructive footguns, credential leaks, self-tampering commands, and runaway token/cost loops** across coding agents. It is built to **complement — not replace — kernel-level OS sandboxes** (such as Claude Code `/sandbox`, Codex Seatbelt/Landlock, or Docker Sandboxes):

- **Defense-in-Depth Pairing:** Use your agent's kernel/container sandbox to enforce hard OS syscall, network, and filesystem isolation against untrusted code execution; pair it with HookGuard for cross-agent flight recording, Secret DLP on allowed workspace writes/MCP calls, retry-loop breaking, `/compact` context hygiene, and session/daily/project FinOps circuit breakers.
- **Known Host Hook Boundaries:**
  - **`workspace_jail`** governs structured file tool calls (`file_read` / `file_write`) with canonical `realpath` + fail-closed dangling symlink checks; arbitrary child processes spawned inside an allowed shell command require an OS sandbox for kernel path confinement.
  - **Cursor** exposes pre-execution hooks for shell (`beforeShellExecution`), file reads (`beforeReadFile`), and MCP (`beforeMCPExecution`), whereas file edits only emit post-execution `afterFileEdit`.
  - **OpenAI Codex CLI** invokes `PreToolUse` for `Bash`, `apply_patch`, and MCP tools, while Codex's internal read-only file viewer bypasses `PreToolUse`.
- **Self-Tamper & Local Dashboard Hardening:** Built-in `recommended` rules block AI agents from running mutating `hookguard` operator commands (`uninstall`, `init`, `allow-once`, `session`, `prune`, `ui`), modifying `hookguard.yaml` / `.hookguard/` / hook JSONs via shell or inline interpreters (`python -c`, `node -e`, `sqlite3`), or calling the local dashboard API (`127.0.0.1:4317`). The local server enforces loopback `Host` validation (DNS-rebinding protection), strict `Origin` checks, and `X-HookGuard-Request: 1` + `application/json` CSRF guards on all mutating endpoints.

---

## Key Features

- **Lean Hot Path (<50ms Engine):** Lazy-split ESM CLI dispatcher (`~9.6 KB`), zero-Zod and zero-YAML `.config-cache.json` hot path, native `node:sqlite` in WAL mode with concurrent write protection, and a lazy-loaded dashboard server.
- **Declarative Security Rules & Team Policy Inheritance (`hookguard.yaml`):** Block or warn on dangerous shell commands (Unix & Windows), sensitive file reads/writes, and **MCP tool calls (`target: mcp` + `args_regex`)** using `regex`, `prefix`, and `glob` matchers. Supports `extends:` for inheriting shared team/org base YAML policies (with cycle detection, rule ID overrides, and optional `locked: true` non-overridable team rules), canonical `realpath` + fail-closed `lstat`/`readlink` dangling symlink resolution, optional **`workspace_jail`** boundary confinement, personal credential store & **data-exfiltration** blocking (`~/.ssh`, `~/.aws`, `~/.kube`, `curl -d @.env`), `/proc/*/environ` & inline interpreter (`node -e` / `python -c`) env-dump blocking, obfuscated/glob `.env` read protection, git history secret-leak blocking (`git show`/`log`/`diff`/`cat-file` + `-S`/`-G` secret searches with credential-rotation alerts), self-tamper protection across HookGuard CLI/API/config/DB/hook files, and opt-in `autonomous`, `database-safe`, `cloud-safe`, and `mcp-safe` presets. Allows safe `.env.example` / `.env.sample` / `.env.template` files out of the box and supports `enforce` and `audit` (shadow) modes.
- **Loop, File Thrashing & Behavioral Token-Misuse Detector:** Automatically blocks repeated consecutive or ping-pong failing shell commands when no files changed in between, and warns by default on rapid single-file thrashing (`file_thrash_action: warn`), single-step **Token Spikes** (`token_spike`), and **Zero-Progress Token Burn** (`misuse_action: warn` with configurable warning cooldowns) — catching unproductive token waste without hard-blocking read-heavy investigation or architecture review sessions.
- **Secret / PII DLP & `PostToolUse` Output Scanner (`secret_dlp` & `output_scanner`):** Fast (<5ms), zero-dependency scanner on `file_write` content, `shell` arguments, and `mcp` arguments catching hardcoded OpenAI/Anthropic `sk-` keys, GitHub `ghp_`/`github_pat_` tokens, AWS `AKIA` keys, Google `AIza` keys, Slack `xox` tokens, PEM private keys, JWT/Bearer tokens, and optional high-entropy secrets — plus `PostToolUse` scanning for accidental secret leaks in tool stdout and indirect prompt-injection / steganographic Unicode smuggling.
- **Local SQLite Telemetry, Session/Daily/Project Budget Caps & `Allow-Once` Leases:** Persists sessions, tool calls, and alerts in `~/.hookguard/data.db` with exact JSONL transcript usage ingestion (Claude Code, Codex CLI, and Antigravity `PLANNER_RESPONSE`), per-session, **daily (`daily_limit_usd`)**, and **project-wide (`project_limit_usd`)** 80% warning / 100% cap thresholds, live per-session turn/budget extension (`hookguard session extend`), short-lived single-use `hookguard allow-once` leases (so you never have to weaken `hookguard.yaml` for a one-off command), telemetry pruning (`hookguard prune`), and fire-and-forget background webhook notifications (Slack, Discord, Telegram, or JSON).
- **Smart Non-Blocking `/compact` Context Advisor (`context_advisor`):** Tracks instantaneous active context window size (`<2ms` tail reader across Antigravity, Claude Code, and Codex transcripts), emits non-blocking inline `/compact` reminders at `warn_tokens` (140K) / `critical_tokens` (200K) with a 40K-token cooldown (never opening `ask`/`force_ask` dialogs!), and automatically resets warnings + increments `Compacted ×N` when `/compact` runs (`CHECKPOINT`, `compact_boundary`, or `>45%` token drop).
- **Local Web Control Center (`hookguard ui`):** Dark-mode React + Tailwind dashboard with live SSE event streaming (`/api/stream`), project/worktree rollups, server-side paginated session/alert search & filters, `Active Context` + `⚡ Needs /compact` badges, one-click `+100 Calls` / `+$5 Budget` session extensions, "+ Block Rule" and "Allow Once (5m)" actions, Markdown/JSON session audit exports, Rule Sandbox & History Replay Diff, Zod-validated YAML editor, and a built-in searchable **`? Guide`** drawer.

<details>
<summary><strong>More Dashboard Screenshots (Sessions &amp; /compact Badges, Session Inspector, Alerts, Rule Sandbox, System &amp; Doctor, Quick Guide)</strong></summary>

#### Sessions Table & Active Context (`/compact` & `Compacted ×N` Badges)
![HookGuard Sessions and Active Context](./docs/images/sessions-and-context.png)

#### Session Inspector Drawer (Quota Extension, Audit Export & Event Timeline)
![HookGuard Session Inspector Drawer](./docs/images/session-drawer.png)

#### Alerts & Loop Detection
![HookGuard Alerts and Loop Detection](./docs/images/alerts-and-loops.png)

#### 1-Click Guard Toggles, Rule Sandbox & Zod YAML Editor
![HookGuard Rules Sandbox and YAML Editor](./docs/images/rules-sandbox-and-replay.png)

#### System Health Diagnostics (`doctor`), Allow-Once Leases & Storage Pruning
![HookGuard System Health and Doctor Diagnostics](./docs/images/system-doctor.png)

#### Built-In Searchable Quick Guide (`? Guide`)
![HookGuard Interactive Quick Guide](./docs/images/quick-guide-drawer.png)

</details>

---

## How HookGuard Compares

| Capability | HookGuard | Single-purpose hook scripts |
| :--- | :---: | :---: |
| Multi-agent (Tier 1: `Claude Code`, `Antigravity`, `Cursor`, `Codex CLI`; Tier 2: `Gemini CLI`, `OpenCode`, `Windsurf`, `Cline / Roo Code`) | Yes (`npm i -g hookguard-cli && hookguard init`) | Usually Claude Code only |
| Security guardrails (Unix + Windows + `realpath` symlink + `workspace_jail` + Secret/PII DLP + `PostToolUse` output scanner + `database-safe` / `cloud-safe` / `mcp-safe` presets) | Yes | Partial |
| Loop, file-thrashing & zero-progress token-misuse detector | Yes | Separate tool |
| Session, daily & project USD/turn budget caps (exact JSONL ingestion + 1-click live `+100 Calls` / `+$5` / `Allow-Once` recovery) | Yes | Separate tool |
| Smart non-blocking `/compact` Context Advisor (`<2ms` tail reader + auto-reset on `/compact`) | Yes | None |
| Local SQLite telemetry + Dark-mode SSE Web UI (`hookguard ui`) + Audit Export + `? Guide` | Yes | CLI-only |
| Rule dry-run & history replay (`hookguard test --replay`) + `hookguard doctor` | Yes | None |
| Zero native C++ build dependencies (`node:sqlite`) | Yes | Varies |

---

## Quick Start

### Requirements

- **Node.js >= 22.5** (uses built-in `node:sqlite` — no `node-gyp` / C++ compilation required)
- `pnpm` (for building from source)

### Install via npm

Agent lifecycle hooks invoke `hookguard` directly from your `PATH`, so install `hookguard-cli` globally first:

```bash
npm install -g hookguard-cli
hookguard init
hookguard doctor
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

This creates `hookguard.yaml` in your project root and smartly merges HookGuard hooks **only** for agents detected in your workspace or user home directory (avoiding unnecessary config folders in clean Git repositories) without overwriting existing hooks.

Target a single agent or auto-detect and wire all installed agents globally:
```bash
hookguard init --global
hookguard init --agent claude-code
hookguard init --agent antigravity
hookguard init --agent cursor
hookguard init --agent codex
hookguard init --agent gemini-cli
hookguard init --agent opencode
hookguard init --agent windsurf
hookguard init --agent cline
```

### Agent-Specific Setup Notes

Make sure `hookguard` is available on your `PATH` (via `npm link` / global install) and **start a new agent session** after running `hookguard init` so the agent reloads its hook configuration.

- **Claude Code:** Reads `.claude/settings.json` (project) or `~/.claude/settings.json` (global). Intercepts `Bash`, `Read`, `Edit`, `Write`, and MCP tool calls via `PreToolUse` / `PostToolUse`.
- **Antigravity:** Reads `.agents/hooks.json` at the workspace root or `~/.gemini/config/hooks.json` (global). Intercepts `run_command`, `read_file`, `edit_file`, `write_file`, and MCP tools via `PreToolUse` / `PostToolUse`, and runs non-blocking turn-start `/compact` context checks via `PreInvocation` (`hookguard advise`). Maps `warn` to `force_ask` so Auto-Run / Always-Allow cache never silently bypasses warnings.
- **Cursor:** Reads `.cursor/hooks.json` (project) or `~/.cursor/hooks.json` (global). Intercepts `beforeShellExecution`, `beforeReadFile`, `beforeMCPExecution`, `afterShellExecution`, `afterFileEdit`, and `afterMCPExecution`.
- **OpenAI Codex CLI:** Reads `.codex/hooks.json` (project) or `~/.codex/hooks.json` (global).
  1. Enable hooks in `~/.codex/config.toml` (or `%USERPROFILE%\.codex\config.toml` on Windows):
     ```toml
     [features]
     hooks = true
     ```
  2. Trust the project directory when prompted by Codex so project-level `.codex/hooks.json` is allowed to run.
  3. Note that Codex `PreToolUse` intercepts **`Bash`**, **`apply_patch`**, and **MCP** tool calls (Codex's built-in read-only file viewer does not invoke `PreToolUse`).
- **Gemini CLI, OpenCode, Windsurf & Cline / Roo Code:** Automatically wired via `hookguard init` (project) or `hookguard init --global` (global) using each agent's native `PreToolUse` / `PostToolUse` JSON lifecycle protocol (see [Getting Started](./docs/getting-started.md) for per-agent details).

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `hookguard init` | Generate `hookguard.yaml` and register hooks for supported agents (`--global` auto-detects installed agents) |
| `hookguard uninstall` | Cleanly remove HookGuard hooks from agent configuration files (`--global` / `--remove-config` supported) |
| `hookguard check` | `PreToolUse` hook handler — reads JSON from `stdin`, evaluates rules/loops/budget, writes JSON decision to `stdout` |
| `hookguard log` | `PostToolUse` hook handler — correlates execution result/errors, scans tool output, and ingests exact JSONL usage in SQLite |
| `hookguard advise` | `PreInvocation` hook handler — non-blocking turn-start `/compact` context advisor (`invocationNum === 0`) |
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
  file_thrash_threshold: 10
  file_thrash_window_seconds: 120
  file_thrash_action: warn
  action: block

budget:
  enabled: true
  session_limit_usd: 5.0
  warn_at_percent: 80
  block_at_percent: 100
  on_exceed: block

context_advisor:
  enabled: true
  warn_tokens: 140000
  critical_tokens: 200000
  cooldown_tokens: 40000

ui:
  host: "127.0.0.1"
  port: 4317
```

---

## Architecture

![HookGuard v0.5.0 System Architecture](./docs/images/architecture-infographic.png)

```text
8 AI Coding Agents (Claude Code · Antigravity · Cursor · Codex · Gemini CLI · OpenCode · Windsurf · Cline)
   │  stdin JSON (PreToolUse / PostToolUse / PreInvocation)
   ▼
hookguard CLI (bundled ESM hot path, <50ms)
   ├── Hook Adapters          (auto-detects 8 agent schemas & normalizes shell / file / MCP actions)
   ├── Security & DLP Engine  (regex/prefix/glob/MCP rules, realpath symlink jail, Secret DLP & Output Scanner)
   ├── Loop & Misuse Detector (consecutive & ping-pong commands, file thrashing, zero-progress token burn)
   ├── Budget & Context Guard (session/daily/project USD & turn caps + non-blocking /compact Context Advisor)
   └── SQLite WAL Store       (~/.hookguard/data.db + single-use Allow-Once leases)
                                │
                                ▼
                   hookguard ui (Local SSE API + React Control Center + Rule Sandbox)
```

---

## Development & Contributing

```bash
pnpm typecheck                  # TypeScript strict check (CLI/core)
pnpm --dir web exec tsc --noEmit # TypeScript strict check (Dashboard UI)
pnpm build                      # Build CLI bundle + React dashboard
pnpm test                       # Run all 140 unit, storage, concurrency, security-hardening, server, benchmark & E2E tests
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines on adding new agent adapters or rules.

---

## License

[MIT](./LICENSE)

# CLI & Architecture Reference

## System Architecture

```mermaid
flowchart TD
  subgraph Agents["8 Supported AI Coding Agents"]
    A1["Claude Code"]
    A2["Antigravity"]
    A3["Cursor & Windsurf"]
    A4["Codex CLI & Gemini CLI"]
    A5["OpenCode & Cline"]
  end

  Agents -->|"stdin JSON (PreInvocation / PreToolUse / PostToolUse)"| CLI["hookguard CLI (Bundled ESM, <50ms)"]

  subgraph HotPath["Synchronous Guardrail & Telemetry Engine"]
    AD["Adapter Auto-Detection & Action Classifier"]
    AL["Allow-Once Lease Matcher"]
    RE["Security Rules, Presets & Workspace Jail"]
    DLP["Secret / PII DLP & Output Scanner"]
    LP["Loop, Thrashing & Token-Misuse Detector"]
    BG["Multi-Scope USD & Turn Budget Controller"]
    CA["Smart /compact Context Advisor (<2ms Tail Reader)"]
  end

  CLI --> AD --> AL --> RE --> DLP --> LP --> BG --> CA
  CA -->|"stdout JSON (allow / ask / deny / injectSteps)"| Agents
  CA <--> DB[("SQLite WAL Store\n~/.hookguard/data.db")]
  CFG["hookguard.yaml\n(+ extends: base policies)"] --> RE

  DB <--> UI["hookguard ui\nLocal HTTP API + Live SSE React Control Center"]
  CA -.->|"Fire-and-forget"| WH["Optional Webhook Notifier\n(Slack / Discord / Telegram / JSON)"]
```

---

## Commands Overview

```text
hookguard <command> [options]
```

| Command | Lifecycle / Role | Description |
| :--- | :--- | :--- |
| `hookguard init` | Setup | Create `hookguard.yaml` and merge hook registrations into agent config files |
| `hookguard uninstall` | Setup | Cleanly remove HookGuard entries from agent config files without touching other hooks |
| `hookguard check` | `PreToolUse` / `BeforeTool` | Read tool call JSON from `stdin`, evaluate guardrails/loops/budgets, print JSON decision to `stdout` |
| `hookguard log` | `PostToolUse` / `AfterTool` | Record execution status, scan tool output, ingest exact JSONL usage, update active context |
| `hookguard advise` | `PreInvocation` | Non-blocking turn-start (`invocationNum === 0`) `/compact` context advisor |
| `hookguard status` | Diagnostics | Print terminal summary of sessions, blocked calls, loops, spend, and latency |
| `hookguard doctor` | Diagnostics | Run 6 health checks across Node runtime, `PATH`, YAML schema, hook files, SQLite WAL, and self-test |
| `hookguard test` | Policy Dry-Run | Dry-run rules against `--cmd`, `--file`, `--mcp`, or `--replay` historical SQLite events |
| `hookguard allow-once` | Recovery | Grant a short-lived single-use lease (`--ttl`, default `300s`) for a blocked command/file/MCP action |
| `hookguard session extend` | Recovery | Live-extend an active or capped session's `--calls` and/or `--budget` allowance |
| `hookguard prune` | Maintenance | Delete telemetry sessions, tool events, alerts, and expired leases older than `--days` |
| `hookguard ui` | Dashboard | Start the local dark-mode SSE web dashboard (default `http://127.0.0.1:4317`) |

---

## Command Details & Examples

### `hookguard init` & `hookguard uninstall`

```bash
# Workspace setup for all default agents
hookguard init

# Global setup across your machine
hookguard init --global

# Target a single agent
hookguard init --global --agent antigravity

# Overwrite existing hookguard.yaml with defaults
hookguard init --force

# Cleanly remove HookGuard hooks (add --remove-config to also delete hookguard.yaml)
hookguard uninstall --global
```

### `hookguard check`, `hookguard log` & `hookguard advise`

Invoked automatically by your coding agent over `stdin`/`stdout`. You can also test payloads manually:

```bash
# Test PreToolUse blocking
echo '{"session_id":"demo-1","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git push --force origin main"}}' | hookguard check

# Test Antigravity PreInvocation context advisor
echo '{"conversationId":"demo-2","hookEventName":"PreInvocation","invocationNum":0,"transcriptPath":"./transcript.jsonl"}' | hookguard advise --adapter antigravity
```

### `hookguard test` (Dry-Run & History Replay)

```bash
# Dry-run a shell command
hookguard test --cmd "terraform destroy -auto-approve"

# Dry-run a file read or write (--action read | write)
hookguard test --file ".env.local" --action read

# Dry-run an MCP call with serialized JSON arguments
hookguard test --mcp "supabase/execute_sql" --args '{"query":"TRUNCATE users;"}'

# Replay recorded SQLite events against your current hookguard.yaml (--json supported)
hookguard test --replay --limit 50
hookguard test --replay --session a84f29c1 --json
```

### `hookguard allow-once` & `hookguard session extend`

```bash
# Grant a 5-minute single-use lease for a legitimate blocked action
hookguard allow-once --cmd "git push --force-with-lease origin feat/v0.5.0" --ttl 300
hookguard allow-once --file ".env.staging" --action read --ttl 300
hookguard allow-once --mcp "stripe/create_refund" --ttl 300

# Extend the most recent session (or pass an explicit session ID / prefix)
hookguard session extend --calls 100 --budget 5
hookguard session extend a84f29c1 --calls 200 --json
```

### `hookguard status`, `hookguard doctor`, `hookguard prune` & `hookguard ui`

```bash
hookguard status --limit 10
hookguard status --json

hookguard doctor
hookguard doctor --json

hookguard prune --days 30 --json

hookguard ui --host 127.0.0.1 --port 4317
```

---

## Complete CLI Flags Reference

| Flag | Applies To | Description |
| :--- | :--- | :--- |
| `--adapter <name>` | `check`, `log`, `advise` | Force adapter: `claude-code`, `antigravity`, `cursor`, `codex`, `gemini-cli`, `opencode`, `windsurf`, `cline`, `generic` |
| `--agent <name>` | `init`, `uninstall` | Target agent (`all` or any of the 8 agent names; default `all`) |
| `--global` | `init`, `uninstall` | Target machine-global agent hook files and `~/.hookguard/hookguard.yaml` |
| `--force` | `init` | Overwrite existing `hookguard.yaml` |
| `--remove-config` | `uninstall` | Delete `hookguard.yaml` in addition to removing hook registrations |
| `--config <path>` | `check`, `log`, `advise`, `status`, `doctor`, `test`, `prune`, `ui` | Explicit path to `hookguard.yaml` |
| `--cmd <command>` | `test`, `allow-once` | Shell command target |
| `--file <path>` | `test`, `allow-once` | File path target (pair with `--action read\|write`) |
| `--mcp <server/tool>` | `test`, `allow-once` | MCP server/tool target |
| `--args <json>` | `test` | Serialized JSON arguments for `--mcp` dry-run testing |
| `--action <read\|write>` | `test`, `allow-once` | File operation mode for `--file` (default `read`) |
| `--ttl <seconds>` | `allow-once` | Lease expiration window in seconds (default `300`) |
| `--replay` | `test` | Replay recorded SQLite pre-tool events against current `hookguard.yaml` |
| `--session <id>` | `test --replay`, `session extend` | Filter or target a specific session ID (or prefix for `session extend`) |
| `--calls <number>` | `session extend` | Extra operational tool calls to add |
| `--budget <usd>` | `session extend` | Extra USD budget allowance to add |
| `--days <number>` | `prune` | Retention cutoff in days (default `30`) |
| `--limit <number>` | `status`, `test --replay` | Maximum rows to display/evaluate |
| `--host <addr>` | `ui` | Bind address for dashboard server (default `127.0.0.1`) |
| `--port <number>` | `ui` | Port for dashboard server (default `4317`) |
| `--json` | `status`, `doctor`, `test`, `allow-once`, `session`, `prune`, `uninstall` | Emit machine-readable JSON output |
| `-h, --help` | All | Show CLI usage help |
| `-v, --version` | All | Print HookGuard version |

---

## Environment Variables & Exit Codes

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `HOOKGUARD_HOME` | `~/.hookguard` | Override global HookGuard directory (config & default SQLite location) |
| `HOOKGUARD_DB` | `$HOOKGUARD_HOME/data.db` | Explicit path to the SQLite telemetry file (or `:memory:` in tests) |
| `CODEX_HOME` | `~/.codex` | Custom OpenAI Codex CLI configuration directory |

- **Lifecycle hooks (`check`, `log`, `advise`)** exit with code **`0`** and communicate decisions via structured JSON on `stdout` (failing open safely if `stdin` is malformed).
- **Diagnostic/CLI commands (`doctor`, `test`)** exit with code **`1`** when health checks fail or required arguments are missing.

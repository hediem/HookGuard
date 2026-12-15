# Getting Started with HookGuard

HookGuard is a vendor-neutral cross-agent flight recorder, loop breaker, accidental-footgun guardrail, FinOps circuit breaker, and `/compact` context advisor across AI coding agents.

It runs synchronously as a user-space lifecycle hook over `stdin`/`stdout` JSON (complementing your agent's OS sandbox) and persists telemetry locally in `~/.hookguard/data.db` using Node's built-in `node:sqlite` in WAL mode.

---

## 1. Prerequisites & Installation

- **Node.js `>= 22.5.0`** (provides native `node:sqlite` — no `node-gyp` or C++ compiler toolchain needed)

### Global Install via npm (Required for `PATH`)

Agent lifecycle hooks invoke `hookguard` directly from your `PATH`, so always install globally before running `hookguard init`:

```bash
npm install -g hookguard-cli
hookguard --version
hookguard init
hookguard doctor
```

### Install as an Agent Skill or Claude Code Plugin

```bash
# Add the HookGuard Agent Skill (Claude Code, Codex, Cursor, Gemini CLI, OpenCode)
npx skills add hediem/HookGuard

# Or load locally as a Claude Code plugin
claude --plugin-dir ./HookGuard
```

---

## 2. Workspace vs. Global Setup

You can register HookGuard **per repository** (committed or local to a project) or **globally** across every repository on your machine.

```mermaid
flowchart TD
  A["Agent Tool / Turn Lifecycle Event"] --> B["hookguard check / log / advise"]
  B --> C{"Find hookguard.yaml"}
  C -->|"1. Walk up from workspace CWD"| D["./hookguard.yaml (Workspace Policy)"]
  C -->|"2. Fallback to HOOKGUARD_HOME"| E["~/.hookguard/hookguard.yaml (Global Policy)"]
  C -->|"3. Fallback if missing/invalid"| F["Built-in Safe Defaults"]
  D --> G["Optional extends: Base Team Policies (locked: true)"]
  E --> G
  F --> H["SQLite WAL Telemetry (~/.hookguard/data.db)"]
  G --> H
```

| Scope | Command | Config Written | Best For |
| :--- | :--- | :--- | :--- |
| **Global (Machine-Wide)** | `hookguard init --global` | `~/.hookguard/hookguard.yaml` | Protecting all repositories automatically without per-repo setup |
| **Workspace (Per-Repo)** | `hookguard init` | `./hookguard.yaml` | Project-specific presets (`database-safe`, `cloud-safe`), custom rules, or shared team configs |
| **Single Agent Only** | `hookguard init --agent antigravity` | `./hookguard.yaml` (or `~/.hookguard/...` with `--global`) | Enabling HookGuard on one specific agent without touching others |

> [!TIP]
> **Global hooks + Workspace overrides work together seamlessly.** You can install hooks once with `hookguard init --global`, and drop a project-specific `hookguard.yaml` into any repository that needs stricter presets or custom rules.

---

## 3. Supported Agents (Tier 1 & Tier 2)

Running `hookguard init` (or `hookguard init --global`) automatically detects installed agents from your workspace or user home directory so clean repositories are never cluttered with unused agent config folders. You can also wire any agent explicitly with `hookguard init --agent <name>`.

### Tier 1 — First-Class & Deeply Verified

| Agent | CLI Target (`--agent`) | Workspace Hook File | Global Hook File | Lifecycle Events Wired |
| :--- | :--- | :--- | :--- | :--- |
| **Claude Code** | `claude-code` | `.claude/settings.json` | `~/.claude/settings.json` | `PreToolUse`, `PostToolUse` |
| **Antigravity** | `antigravity` | `.agents/hooks.json` | `~/.gemini/config/hooks.json` | `PreInvocation`, `PreToolUse`, `PostToolUse` |
| **Cursor** | `cursor` | `.cursor/hooks.json` | `~/.cursor/hooks.json` | `beforeShellExecution`, `beforeReadFile`, `beforeMCPExecution`, `afterShellExecution`, `afterFileEdit`, `afterMCPExecution` |
| **OpenAI Codex CLI** | `codex` | `.codex/hooks.json` | `~/.codex/hooks.json` | `PreToolUse`, `PostToolUse` |

### Tier 2 — Community / Lifecycle Compatible

| Agent | CLI Target (`--agent`) | Workspace Hook File | Global Hook File | Lifecycle Events Wired |
| :--- | :--- | :--- | :--- | :--- |
| **Gemini CLI** | `gemini-cli` | `.gemini/settings.json` | `~/.gemini/settings.json` | `BeforeTool`, `AfterTool` |
| **OpenCode** | `opencode` | `.opencode/hooks.json` | `~/.config/opencode/hooks.json` | `tool.execute.before`, `tool.execute.after` |
| **Windsurf** | `windsurf` | `.windsurf/hooks.json` | `~/.codeium/windsurf/hooks.json` | `pre_run_command`, `pre_read_code`, `pre_write_code`, `post_run_command`, `post_write_code` |
| **Cline / Roo Code** | `cline` | `.clinerules/hooks/hooks.json` | `~/.cline/hooks.json` | `PreToolUse`, `PostToolUse` |

### Important Agent-Specific Notes

1. **Start a fresh chat session** after running `hookguard init` so your agent reloads its hook configuration.
2. **Antigravity (`~/.gemini/config/hooks.json` or `.agents/hooks.json`):**
   - Registers `PreInvocation` (`hookguard advise --adapter antigravity`) for non-blocking inline `/compact` context advisories at turn start (`invocationNum === 0`), alongside `PreToolUse` (`check`) and `PostToolUse` (`log`).
   - Maps `warn` decisions to `force_ask` so Auto-Run / cached tool permissions never silently bypass human review.
3. **OpenAI Codex CLI (`~/.codex/config.toml`):**
   - Enable the hooks feature flag in `~/.codex/config.toml` (or `%USERPROFILE%\.codex\config.toml` on Windows):
     ```toml
     [features]
     hooks = true
     ```
   - Mark your project directory as trusted when prompted by Codex so workspace hooks are permitted to execute.

---

## 4. Verifying Your Installation (`hookguard doctor`)

Run `hookguard doctor` in your terminal (or open the **System & Doctor** tab in `hookguard ui`) to validate every layer of your setup:

```bash
hookguard doctor
```

`hookguard doctor` performs **6 automated checks**:
1. **Node.js runtime:** Confirms `>= 22.5.0` for native `node:sqlite`.
2. **CLI on `PATH`:** Ensures agent subprocesses can invoke `hookguard`.
3. **Configuration (`hookguard.yaml`):** Validates YAML syntax, `extends:` inheritance, regex compilation, and Zod schema rules.
4. **Agent hook registrations:** Inspects project and global JSON hook files for syntax errors and active HookGuard entries.
5. **SQLite telemetry store:** Verifies `~/.hookguard/data.db` permissions and `journal_mode=wal`.
6. **Synthetic self-test:** Runs an in-memory `<50ms` check confirming destructive commands are blocked while safe commands (`pnpm test`) pass.

![System Health Diagnostics & Allow-Once Leases](./images/system-doctor.png)

---

## 5. Next Steps

- Launch the real-time web control center:
  ```bash
  hookguard ui
  ```
- Read the **[Dashboard Visual Guide](./dashboard-guide.md)** to learn 1-click unblocking, session extensions, and `/compact` monitoring.
- Explore **[Rules, Presets & Rule Sandbox](./rules-and-sandbox.md)** to customize guardrails and replay historical tool calls.
- Configure **[Budgets, Loop Detection & `/compact` Advisor](./budgets-loops-and-context.md)**.
- Check the **[CLI & Architecture Reference](./cli-reference.md)** for every command and flag.

# Budgets, Loop Detection & Smart `/compact` Context Advisor

Autonomous coding agents can silently burn hundreds of thousands of cached tokens when stuck in a retry loop or dragging an oversized conversation history. HookGuard protects your latency and token spend across four coordinated layers.

---

## 1. Multi-Scope USD Budgets & Exact Usage Ingestion

Configure per-session, daily, and project-wide spending guardrails in `hookguard.yaml`:

```yaml
budget:
  enabled: true
  session_limit_usd: 5.0       # Per-chat cap
  daily_limit_usd: 20.0        # Optional aggregate cap across all chats today
  project_limit_usd: 50.0      # Optional aggregate cap across a repository & its git worktrees
  max_calls_per_session: 200   # Optional operational tool-call cap per session
  warn_at_percent: 80          # Emit warning at 80%
  block_at_percent: 100        # Enforce cap at 100%
  on_exceed: block             # block | warn
  safe_pause_guidance: true    # Instructs agent to wrap up cleanly and summarize status without discarding changes
  exact_usage_ingestion: true  # Parse exact tokens from local agent JSONL transcripts
```

### Exact Transcript Token Ingestion (`usage_source: exact`)
When `exact_usage_ingestion: true` (the default), `hookguard log` (`PostToolUse`) reads the tail of the agent's local JSONL transcript and tracks incremental watermark deltas so resumed sessions never double-count:
- **Antigravity:** Sums `input_tokens`, `cache_read_tokens`, and `output_tokens` across `PLANNER_RESPONSE` steps via `payload.transcriptPath`.
- **Claude Code:** Sums per-turn `input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, and `output_tokens` from `transcript_path`.
- **OpenAI Codex CLI:** Tracks cumulative `token_count` watermarks (`total_token_usage`) from `rollout_path` / `transcript_path`.
- **Other Agents:** Smoothly falls back to character-based token estimation (`usage_source: estimated`).

### Operational Turn Caps (`max_calls_per_session`)
Bookkeeping and UI meta-tools (`update_focus`, `update_steps`, `TodoWrite`, `TaskUpdate`, `ask_question`, etc.) are automatically excluded from operational call counts so structured planning never penalizes your turn quota.

### Live Quota Extension (No Restart Needed)
When a session hits 80% or 100% of its call or USD cap, extend it live from the dashboard (**`+100 Calls`** / **`+$5`**) or via CLI:

```bash
hookguard session extend --calls 100 --budget 5
```

---

## 2. Loop, Thrashing & Zero-Progress Token-Misuse Detection

```yaml
loop_detection:
  enabled: true
  max_repeated_failures: 3        # Same failing command 3x in a row with zero file edits
  max_same_command: 5             # Same command >5x inside command_window_seconds
  command_window_seconds: 180
  file_thrash_threshold: 10       # Editing the exact same file 10+ times in 120s
  file_thrash_window_seconds: 120
  file_thrash_action: warn        # warn (default) | block
  action: block                   # Hard-blocks repeated failing / consecutive command loops

token_misuse:
  enabled: true
  max_step_tokens: 30000          # Single-step token spike threshold
  spike_action: warn
  zero_progress_call_threshold: 80   # 80+ read/search calls with zero file writes
  zero_progress_token_threshold: 2000000
  misuse_action: warn             # warn (default, non-interactive advisory) | block
  warn_cooldown_calls: 15
```

- **Consecutive & Ping-Pong Command Loops (`action: block`):** Normalizes shell command whitespace/quotes and blocks repetitive failing retries when no file was edited in between.
- **File Thrashing (`file_thrash_action: warn`):** Warns by default when an agent edits the same file 10+ times within 120s (can be set to `block` for strict unattended runs).
- **Zero-Progress Token Burn (`misuse_action: warn`):** Distinguishes productive heavy coding sessions (where source files are being written) from stalled exploration loops burning `2M+` tokens across `80+` consecutive read-only steps (while exempting ephemeral subagents), logging a non-interactive warning with a 15-call cooldown so deep investigation and code-review sessions aren't interrupted.

---

## 3. Smart Non-Blocking `/compact` Context Advisor

As a chat's active context window grows past `140K–200K` tokens, model time-to-first-token slows down and cached input costs compound on every tool step. Running `/compact` compresses conversation history and restores snappy response times.

### Design Principle: 100% Non-Blocking
Unlike security rules, **Context Advisor never blocks tool execution and never opens an `ask` / `force_ask` confirmation dialog.**

```mermaid
sequenceDiagram
  participant User
  participant Agent as Coding Agent
  participant HG as HookGuard (<2ms Tail Reader)
  participant DB as SQLite (sessions)

  User->>Agent: New prompt / tool execution
  Agent->>HG: PreInvocation (invocationNum=0) or PostToolUse
  HG->>HG: Read tail of transcript.jsonl (ActiveContextSnapshot)
  alt Compaction detected (CHECKPOINT / compact_boundary / >45% token drop)
    HG->>DB: compact_count += 1, last_compact_warn_tokens = 0
    HG-->>Agent: {} (Warning cleanly reset!)
  else Active Context >= warn_tokens (140K) & Cooldown (40K) elapsed
    HG->>DB: Update active_context_tokens & last_compact_warn_tokens + log alert
    HG-->>Agent: Non-blocking inline reminder (user_markdown / additionalContext)
  else Healthy or within cooldown
    HG->>DB: Update active_context_tokens
    HG-->>Agent: {} / allow
  end
```

### How Active Context & `/compact` Reset Work Across Agents

1. **Instantaneous Active Context (`ActiveContextSnapshot` in `<2ms`):**
   - **Antigravity:** `input_tokens + cache_read_tokens` of the latest `PLANNER_RESPONSE`.
   - **Claude Code:** `input_tokens + cache_creation_input_tokens + cache_read_input_tokens` of the latest assistant turn.
   - **OpenAI Codex CLI:** `last_token_usage` from the latest `token_count` event.
   - **Transcript-less Agents:** Cumulative estimated tokens since start/reset, plus `fallback_warn_calls` (default `80` calls).
2. **Non-Blocking Inline Chat Advisory (Channel 1):**
   - **Antigravity (`PreInvocation` via `hookguard advise`):** Fires **only when `invocationNum === 0`** (start of a new turn) and injects a strict protojson `CortexStepSystemMessage` (`injectSteps`) so Antigravity renders a System Message row and the model appends a 1-line `/compact` reminder at the end of its user-facing reply. Follow-up tool steps (`invocationNum >= 1`) exit in `<1ms` with `{}`.
   - **Claude Code / Codex CLI / Gemini CLI / Cline:** Attaches a 1-line `hookSpecificOutput.additionalContext` (or `contextModification`) reminder while keeping `decision: "allow"`.
3. **Automatic Detection & Reset After `/compact`:**
   - Detects transcript compaction markers (`type === "CHECKPOINT"` in Antigravity, `compact_boundary` / `summary` in Claude Code, `compacted` in Codex) **or** a `>45%` drop in `activeContextTokens` (including live file-stat sync in `hookguard ui` before the next prompt is even sent).
   - Automatically increments `compact_count` (`Compacted ×N` badge in `hookguard ui`) and resets `last_compact_warn_tokens` to `0` so warnings never nag after compaction.
4. **Ephemeral Subagent Awareness:**
   - Child subagents (e.g., Antigravity `browser`/`research`/`self` sessions with `parent_conversation_id`, or Claude Code `/subagents/*.jsonl` workers) cannot be `/compact`ed interactively by the user.
   - HookGuard automatically labels them `Subagent` in `hookguard ui` instead of showing `⚡ Needs /compact`, suppresses user-facing `/compact` banners & alerts, and sends an internal model-only wrap-up hint if a subagent exceeds `critical_tokens`.

### Configuration (`context_advisor`)

```yaml
context_advisor:
  enabled: true
  warn_tokens: 140000       # Amber "⚡ Needs /compact" badge + first inline reminder
  critical_tokens: 200000   # Red "⚡ Needs /compact" badge + critical alert severity
  cooldown_tokens: 40000    # Minimum extra context growth before reminding again
  fallback_warn_calls: 80   # Fallback call threshold for agents without JSONL transcripts
```

You can also toggle **Context `/compact` Advisor** on or off with 1 click in **`hookguard ui` → Rules (YAML)**.

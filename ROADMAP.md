# HookGuard Roadmap & Engineering Backlog

A living tracker of completed milestones, community-driven improvements, live dogfooding bugfixes, and upcoming features for **HookGuard**.

> **Maintenance workflow:** Whenever an item is implemented, tested, and released, check its box (`[x]`), append the version/commit reference, and move it under the corresponding release section. Every entry records **why** it exists so design context is never lost.

---

## Up Next — Maintenance & Patch Backlog

- [ ] **Review and resolve open Dependabot PRs (`#4`, `#5`, `#6`, `#7`, `#9`, and CI failure on `#13` `vitest 5`)**
  - **Source:** GitHub CI (`hediem/HookGuard/pulls`).
  - **Why:** Keeps TypeScript, `tsup`, `lucide-react`, `@vitejs/plugin-react`, and `vitest` up to date without introducing test regressions.

---

## Mid-Term — `v0.6.0+` (Ecosystem Presets, Observability & Native UX)

- [ ] **Infrastructure safety presets: `k8s-safe` and `terraform-safe`**
  - **Source:** Post-`v0.4.2` architecture planning.
  - **Why:** Extends one-line safety presets to Kubernetes (`kubectl delete namespace/prod`, unintended prod context switches) and Terraform (`terraform destroy`, `apply -auto-approve`), where a single stray agent command can take down production infrastructure.
- [ ] **Optional OpenTelemetry (OTLP) and JSONL syslog export**
  - **Source:** Team/enterprise observability planning.
  - **Why:** Allows engineering teams to forward security blocks, loop detections, and budget alerts into Grafana, Datadog, or SIEM tools while keeping the hot path 100% local and sub-50ms.
- [ ] **Native interactive approval (Desktop Notification / Tray or TUI `Allow Once`)**
  - **Source:** Developer ergonomics planning.
  - **Why:** Lets developers grant a 5-minute single-use `Allow Once` lease directly from an OS notification or terminal prompt without switching to the browser dashboard.
- [ ] **HOL Verified directory listing & badge polish**
  - **Source:** HOL repository verification (`hediem/hookguard`).
  - **Why:** Surfaces verified security scan status directly in the project showcase for teams evaluating HookGuard.

---

## Long-Term — `v1.0+` (Optional Open-Core Layer)

- [ ] **Managed Team Policy Sync & Cloud Audit Dashboard (optional paid/hosted tier; local CLI & SQLite UI remain 100% free & MIT)**
  - **Source:** Initial v1/v2 Open-Core architecture plan.
  - **Why:** Gives 5–50 person engineering teams centralized compliance audit trails (SOC2/security review) and synced org-wide rule packs without adding any cloud dependency or account requirement for local users.

---

## Shipped History (Completed)

### `v0.5.1` — Hardening, Community Feedback & Live Telemetry Fixes
- [x] **In-band `PostToolUse` `additionalContext` warning for `output_scanner` (`output_scanner.inject_warning`)** — *Why:* Because `PostToolUse` runs after a tool returns, it cannot retroactively block that call; returning an explicit in-band `additionalContext` / `contextModification` warning alerts the model to treat the previous tool output strictly as untrusted data before its next turn (from LinkedIn community feedback).
- [x] **Fix `context-compact-critical` alert threshold label (`critical_tokens` instead of `warn_tokens`)** — *Why:* Critical alerts previously displayed `warn_tokens` even when crossing `critical_tokens`, causing misleading threshold labels in Alerts and webhooks.
- [x] **Exclude bookkeeping/meta tools from session, daily, and project USD budget blocks** — *Why:* Keeps Safe Pause wrap-up steps (`update_focus`, `update_steps`, `send_message`, `TodoWrite`) unblocked consistently across both turn-cap and cost-cap checks.
- [x] **Reduce `output_scanner` false positives on Markdown fenced code blocks + add `output_scanner.ignore_paths`** — *Why:* Strips triple-backtick/tilde fenced blocks on Markdown reads while preserving raw invisible Unicode smuggling detection, and lets teams silence noisy doc/fixture paths independently from `secret_dlp`.
- [x] **Optimize `PreToolUse` hot-path latency (`conversation_summaries.db` caching, deferred call-count scans, SQLite `PRAGMA user_version`)** — *Why:* Brings live `PreToolUse` overhead back comfortably under the 50ms budget by skipping redundant DB lookups and DDL checks on every hook invocation.
- [x] **Normalize Windows drive-letter casing in `resolveProjectId`** — *Why:* Prevents `c:\...` and `C:\...` from splitting the same Windows repository into duplicate dashboard projects and fragmenting `project_limit_usd`.

### `v0.5.0` — Context Advisor, MCP Guards, Output Scanner & Actionable Control Center (`58fb412`, `22ec85c`)
- [x] **Smart non-blocking `/compact` Context Advisor (`hookguard advise`, `<2ms` tail reader)** — *Why:* Long 200K+ token chats waste cached-input budget and slow responses; advisory-only nudges (`140K` warn / `200K` critical / `40K` cooldown) with automatic `Compacted ×N` reset keep context lean without interrupting flow.
- [x] **Subagent wrap-up routing (separate from `/compact`)** — *Why:* Dogfooding revealed that subagents cannot invoke `/compact`; HookGuard detects subagents (`is_subagent` / `parent_session_id` / `↳` title) and advises them to wrap up and return control to the parent agent instead.
- [x] **Exact Antigravity transcript usage ingestion + `conversation_summaries.db` official titles** — *Why:* Replaced rough char-based token estimates with exact `PLANNER_RESPONSE` token counts (matching real usage to 4 decimal places) and human-readable sidebar titles.
- [x] **MCP Guard (`target: mcp` + `args_regex`) & `mcp-safe` preset** — *Why:* Agents increasingly call powerful MCP servers (DB, GitHub, Cloudflare, Gmail) that bypass traditional shell/file rules.
- [x] **Workspace Jail, credential-store protection & network exfiltration guards** — *Why:* Stops agents from silently reading/writing outside repository boundaries, touching `~/.ssh`/`~/.aws`/`~/.npmrc`, or piping files to external endpoints via `curl`/`wget`.
- [x] **Daily & project aggregate USD caps (`daily_limit_usd`, `project_limit_usd`)** — *Why:* Parallel sessions and worktrees can exceed intended daily/repo spend even when each individual session stays under `session_limit_usd`.
- [x] **`PostToolUse` Output Scanner (`<2ms`: stdout secret leaks + indirect prompt injection)** — *Why:* Catches accidentally printed credentials and hidden HTML comment / spoofed XML / Trojan-Source BiDi / Unicode Tag smuggling payloads while preserving Persian/Arabic ZWNJ (`U+200C`) and directional isolates (`U+2066..U+2069`).
- [x] **Actionable SSE Control Center (`hookguard ui` v3) + searchable `?` Quick Guide drawer** — *Why:* Added server-side pagination, 1-click `Allow Once (5m)`, `+100 Calls` / `+$5` live recovery, slide-over `SessionDrawer` (`+ Block Rule` + MD/JSON audit export), in-browser Rule Sandbox & History Replay Diff, and an interactive in-app guide.
- [x] **Cross-platform POSIX fix for Windows drive-letter paths in `resolveProjectId` (`22ec85c`)** — *Why:* Linux CI failed when unit tests passed Windows paths (`C:\...`) through `path.resolve()`.
- [x] **5-part visual documentation, architecture infographic, and 2.5-minute walkthrough demo** — *Why:* Improves onboarding and GitHub/Dev.to discoverability with real UI evidence and zero stale screenshots.

### `v0.4.3` — Dogfooding Recovery, Lifecycle Commands & Plugin Ecosystem (`e81f9ea`, `9c736bc`)
- [x] **Session limit extensions (`hookguard session extend` + UI quick-extend)** — *Why:* Dogfooding hit the `200`-call cap mid-task; operators needed a way to extend a single active session without editing global YAML or restarting the chat.
- [x] **`hookguard uninstall` and `hookguard prune` (plus `retention_days`)** — *Why:* Cleanly removes hooks without clobbering user agent configs and prevents `~/.hookguard/data.db` from growing unbounded.
- [x] **Dashboard project/agent/search filters & Claude Code Plugin + Agent Skill + HOL Plugin Scanner CI** — *Why:* Made multi-project telemetry searchable and enabled native plugin discovery and automated security scanning.
- [x] **Monthly npm downloads badge (`img.shields.io/npm/dm/hookguard-cli.svg`) (`2097ff1`)** — *Why:* Weekly badges fluctuate sharply on new packages; monthly downloads give a more accurate adoption signal on both GitHub and npm.

### `v0.4.2` — Dogfooding Signal Quality & Config Isolation (`0b58654`)
- [x] **Bookkeeping/meta-tool filter in `token_misuse` (`isBookkeepingOrMetaTool`)** — *Why:* Live dogfooding showed UI/planning tools (`update_focus`, `update_steps`, `TodoWrite`) inflating `callsSinceCodeWrite` and causing false `token-zero-progress-burn` alerts.
- [x] **Test config isolation & readable session titles** — *Why:* Fixed a dogfooding bug where running `pnpm test` could touch the user's real `~/.hookguard/hookguard.yaml`, and replaced raw UUIDs with readable session titles.

### `v0.4.1` — Community-Driven Bypass Hardening (`6e49439`)
- [x] **Dangling/cyclic symlink fail-closed guard (`lstatSync` + `readlinkSync`, 8-hop cap)** — *Why:* Dev.to community security feedback (Max Quimby) highlighted that `realpathSync` fails on dangling symlinks (`ln -s .env missing` before `.env` exists or `ELOOP`), requiring fail-closed link traversal.
- [x] **`/proc/*/environ`, `node -e` / `python -c` env-dump & `git log -S` secret-search blocks** — *Why:* Closed indirect shell/script channels agents use to dump environment variables when direct `.env` reads are blocked.

### `v0.4.0` — Behavioral Token Misuse, Leases, Team Policies & OIDC Releases (`73bd031`, `b19c871`, `7fc311e`)
- [x] **Progress-aware Token Misuse Detector (`token-spike-step`, `token-zero-progress-burn`)** — *Why:* Inspired by enterprise token-misuse research, implemented locally in `<50ms` (instead of 2-minute cloud delay) to catch zero-edit token-burn spirals early.
- [x] **Single-use 5-minute `Allow Once` leases (`hookguard allow-once`)** — *Why:* Lets developers approve a single blocked command safely without disabling the underlying security rule.
- [x] **Shared team policy inheritance (`extends:`) with optional `locked: true` rules** — *Why:* Allows organizations to enforce non-overridable security baselines across repos while still letting developers customize non-locked local rules.
- [x] **Webhook notifications (Slack / Discord / Telegram / generic HTTP)** — *Why:* Surfaces critical blocks and budget alerts during long autonomous/overnight agent runs.
- [x] **Zero-secret npm OIDC Trusted Publishing + auto GitHub Releases on `v*` tags** — *Why:* Eliminates manual OTP publishing, guarantees npm README/package stays in sync on every release, and attaches Sigstore provenance attestations.

### `v0.3.0` — npm Launch, 8 Agents, Secret DLP & Dry-Run Replay (`63766c7`)
- [x] **Published `hookguard-cli` on npm (`npx hookguard-cli init`)** — *Why:* Zero-clone installation dramatically lowers adoption friction.
- [x] **Sub-5ms Secret / PII DLP scanner** — *Why:* Blocks hardcoded API keys (`sk-`, `ghp_`, `AKIA`, `AIza`, `xox`, PEM blocks) in file writes and shell commands before they ever hit disk or git history.
- [x] **Expanded to 8 AI coding agents + `database-safe` & `cloud-safe` presets + `hookguard doctor` + `hookguard test --replay`** — *Why:* Covers Claude Code, Antigravity, Cursor, Codex CLI, Gemini CLI, Windsurf, Cline/Roo Code, and OpenCode, with instant diagnostics and historical YAML replay testing.

### `v0.2.0` — Bypass Hardening & Parallel Worktree Concurrency
- [x] **Canonical `realpath` symlink checks, glob reads (`cat .en*`), `git show`/`cat-file` history guards & config/hook tamper protection** — *Why:* LinkedIn security feedback (Liam Högberg) pointed out real bypass techniques agents use to work around naive `.env` string matching.
- [x] **Cross-lane concurrency guard & `autonomous` preset** — *Why:* Prevents parallel Git worktree agents from running heavy builds (`next build`, `docker`, `playwright`) simultaneously and exhausting RAM.

### `v0.1.0` — Initial Local Core (`node:sqlite` + `<50ms` Engine)
- [x] **Sub-50ms `PreToolUse`/`PostToolUse` guardrail engine, loop/thrashing detector, session budget tracker & local React/SQLite dashboard** — *Why:* Solves the three core local coding-agent failures (destructive commands, infinite retry loops, and runaway token/cost spend) with zero native C++ build dependencies (`node:sqlite` WAL).

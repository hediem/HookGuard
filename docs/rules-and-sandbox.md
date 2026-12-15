# Security Rules, Presets, DLP & Rule Sandbox

HookGuard evaluates every tool call across **Shell commands**, **File reads/writes**, and **MCP tool invocations** against a layered defense pipeline in under **50ms**.

```mermaid
flowchart LR
  A["Normalized Tool Event"] --> B["Allow-Once Lease Check"]
  B -->|"No active lease"| C["Presets + Custom Rules (First Match Wins)"]
  C --> D["Workspace Jail (Canonical realpath)"]
  D --> E["Secret / PII DLP Scanner"]
  E --> F["Loop & Token-Misuse Detector"]
  F --> G["Session / Daily / Project Budget"]
  G --> H["Decision: allow | warn | block"]
```

---

## 1. Built-In Rule Presets

Enable or toggle presets in `hookguard.yaml` (or with **1 click** in `hookguard ui` → **Rules (YAML)**):

| Preset | Default | What It Protects |
| :--- | :---: | :--- |
| **`recommended`** | Enabled | Blocks recursive forced deletes (Unix & Windows PowerShell), `git push --force`, `git reset --hard`, `curl \| sh`, `.env`/private key reads & symlinks (`realpath` + dangling `lstat` resolution), `~/.ssh`/`~/.aws`/`~/.kube` credentials, `/proc/*/environ` & inline `node -e` / `python -c` env dumps, git history secret hunting (`git log -S`), network data exfiltration (`curl -d @.env`), and self-tampering against HookGuard CLI subcommands, local dashboard `/api/*` endpoints, `hookguard.yaml`, `.hookguard/data.db`, or agent hook files. Allows `.env.example` / `.env.sample` / `.env.template`. |
| **`database-safe`** | Opt-in | Blocks `DROP TABLE/DATABASE/SCHEMA`, `TRUNCATE`, unqualified `DELETE FROM` without a `WHERE` clause, and destructive ORM resets (`prisma migrate reset`, `drizzle-kit drop`). |
| **`cloud-safe`** | Opt-in | Blocks `terraform destroy`, `kubectl delete ns` / `--all`, `aws s3 rm --recursive` / `rb --force`, and `docker compose down -v`. |
| **`mcp-safe`** | Opt-in | Blocks destructive SQL in MCP arguments (`args_regex`), blocks `delete`/`destroy`/`purge`/`revoke` MCP mutations, and requires confirmation (`warn`) before MCP tools send emails/messages or trigger billing charges/refunds. |
| **`autonomous`** | Opt-in | Strict human-authority boundary for unattended runs: blocks `git push`, `main`/`master` branch checkout or merge, WIP discards (`git checkout -- .`), test snapshot overwrites (`__snapshots__`, `*.snap`), and Docker volume pruning. |

---

## 2. Writing Custom Rules (`hookguard.yaml`)

Rules are evaluated in order; user-defined rules can override a built-in preset rule by reusing its `id` (unless the base rule is marked `locked: true`).

```yaml
version: 1
mode: enforce

presets:
  - recommended
  - database-safe
  - mcp-safe

rules:
  # 1. Block shell commands matching a regular expression
  - id: block-prod-k8s-apply
    description: "Prevent direct kubectl apply against production cluster"
    target: command # command | file_read | file_write | mcp | any
    match:
      regex: "\\bkubectl\\s+apply\\b.*--context[=\\s]+prod"
      case_sensitive: false
    action: block # block | warn | allow
    message: "Direct kubectl apply to production is blocked. Open a GitOps PR instead."

  # 2. Protect internal config directories via glob
  - id: protect-billing-secrets
    target: file_read
    match:
      glob:
        - "**/config/billing-live.*"
        - "**/secrets/**"
    action: block
    message: "Reading live billing configuration is blocked."

  # 3. Inspect serialized MCP JSON arguments via args_regex
  - id: warn-prod-slack-broadcast
    target: mcp
    match:
      regex: "^slack/post_message$"
      args_regex: "\"channel\"\\s*:\\s*\"#?(announcements|general)\""
    action: warn
    message: "Confirm before posting to company-wide Slack channels."
```

---

## 3. Team Policy Inheritance & `locked: true`

Share an organization or team baseline across repositories with `extends:`. Rules marked `locked: true` in a parent policy **cannot** be weakened, disabled, or overridden by child workspace configs:

```yaml
# ~/.hookguard/org-base.yaml
version: 1
rules:
  - id: org-no-prod-db-tunnel
    locked: true
    target: command
    match:
      prefix: "fly proxy 5432 -a acme-prod-db"
    action: block
    message: "Locked org policy: production database tunnels are prohibited for AI agents."
```

```yaml
# ./hookguard.yaml (Workspace config)
version: 1
extends:
  - ~/.hookguard/org-base.yaml
presets:
  - recommended
  - cloud-safe
```

---

## 4. Secret DLP, PostToolUse Output Scanner & Workspace Jail

### Pre-Execution Secret / PII DLP (`secret_dlp`)
Scans `file_write` payloads, `shell` arguments, and `mcp` arguments in `<5ms` before execution — catching OpenAI/Anthropic `sk-` keys, GitHub `ghp_`/`github_pat_` tokens, AWS `AKIA` keys, Google `AIza` keys, Slack `xox` tokens, PEM private keys, Bearer/JWT tokens, and optional high-entropy strings (`entropy_detection: true`). Test files (`**/*.test.*`, `**/*.spec.*`) are ignored by default to avoid false positives.

### PostToolUse Output Scanner (`output_scanner`)
Runs during `hookguard log` (`PostToolUse`) in `<2ms` to inspect tool `stdout` / responses for:
1. **Accidental Secret Leaks (`output_secret_leak`):** Redacts the secret preview and logs an alert if a command or MCP response printed live credentials.
2. **Indirect Prompt Injection (`prompt_injection`):** Detects hidden HTML/Markdown instruction comments (outside inline/fenced code examples) and invisible Unicode Tag block steganography (`U+E0000..U+E007F`) without false-positiving on legitimate Persian/Arabic `ZWNJ` (`U+200C`).
3. **In-Band Model Warning (`inject_warning: true`):** Automatically returns a non-blocking `PostToolUse` `additionalContext` (Claude Code, Codex CLI, Gemini CLI) / `contextModification` (Cline) warning reminding the agent to treat tainted tool output strictly as untrusted data before its next turn. Use `output_scanner.ignore_paths` to exclude specific doc or fixture globs.

### Workspace Jail (`workspace_jail`)
Confines `file_read` and `file_write` operations strictly inside the active repository (and git worktree roots), resolving canonical `realpath` symlinks while optionally permitting standard agent skill/scratch directories (`allow_agent_dirs: true`).

---

## 5. Rule Sandbox (Dry-Run) & History Replay Diff

![Rules Editor, 1-Click Toggles & Rule Sandbox](./images/rules-sandbox-and-replay.png)

Before saving changes to `hookguard.yaml`, test them safely in **`hookguard ui` → Rules (YAML)** or from the CLI:

### Interactive UI Sandbox & Replay
- **Rule Sandbox (Dry-Run):** Pick `Shell Command`, `File Read`, `File Write`, or `MCP Tool`, enter a target (plus optional JSON arguments or file content), and click **Evaluate** to test against your **unsaved YAML editor draft** — including canonical symlink path resolution.
- **History Replay Diff:** Click **Replay History vs Draft** to re-evaluate up to 400 recorded SQLite tool calls against your draft YAML and inspect every `Old → New` decision diff (`+blocked`, `+warned`, `+allowed`).

### CLI Dry-Run & History Replay

```bash
# Test a shell command
hookguard test --cmd "kubectl apply -f app.yaml --context prod"

# Test a file write
hookguard test --file ".env.production" --action write

# Test an MCP tool call with JSON arguments
hookguard test --mcp "supabase/execute_sql" --args '{"query":"DELETE FROM users;"}'

# Replay recorded SQLite history against your updated hookguard.yaml
hookguard test --replay
```

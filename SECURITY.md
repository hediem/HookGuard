# Security Policy

## Supported Versions

Security fixes are actively released on the latest `0.5.x` minor line:

| Version | Supported |
| :--- | :---: |
| `0.5.x` | Yes |
| `< 0.5.0` | No |

## Security Model & OS Sandboxing

HookGuard is a **user-space lifecycle hook** acting as a cross-agent flight recorder, accidental-footgun guardrail, loop breaker, and FinOps circuit breaker. It is explicitly designed to **complement — not replace — kernel-level OS sandboxes** (such as Claude Code `/sandbox`, OpenAI Codex Seatbelt/Landlock sandboxing, or Docker Sandboxes):

1. **Complementary Threat Boundary:**
   - HookGuard inspects structured tool-call intents (`PreToolUse`, `PostToolUse`, `PreInvocation`) before and after execution to prevent accidental destructive commands (`rm -rf`, `git reset --hard`, `git push --force`), credential reads/commits (`.env`, private keys, `~/.ssh`, `~/.aws`, Secret DLP), indirect prompt-injection output markers, and runaway retry/cost loops.
   - Kernel-level OS sandboxes enforce syscall, mount-namespace, and network isolation against arbitrary or adversarial binaries executed inside an allowed shell command. For high-risk or untrusted repositories, always run your coding agent inside an OS or container sandbox alongside HookGuard.
2. **Host Lifecycle Hook Boundaries:**
   - **`workspace_jail`** confines structured `file_read` and `file_write` tool calls (with canonical `realpathSync` and fail-closed dangling/cyclic `lstatSync`/`readlinkSync` traversal); it does not intercept filesystem syscalls made inside an allowed shell command.
   - **Cursor** provides pre-execution interception for shell commands (`beforeShellExecution`), file reads (`beforeReadFile`), and MCP calls (`beforeMCPExecution`), while file edits only emit post-execution `afterFileEdit`.
   - **OpenAI Codex CLI** invokes `PreToolUse` on `Bash`, `apply_patch`, and MCP tools, while Codex's internal read-only file viewer does not emit `PreToolUse`.
3. **Anti-Self-Tampering & Local Dashboard Hardening:**
   - Built-in `recommended` rules block AI agents from invoking mutating `hookguard` operator subcommands (`uninstall`, `init`, `allow-once`, `session`, `prune`, `ui`), modifying `hookguard.yaml`, `.hookguard/` (`data.db`, `.config-cache.json`), or agent hook JSON files via shell utilities or inline interpreters (`python -c`, `node -e`, `sqlite3`), or sending HTTP/socket requests to the local dashboard API (`127.0.0.1:4317`).
   - The local `hookguard ui` HTTP server binds to `127.0.0.1` by default, omits wildcard CORS (`Access-Control-Allow-Origin: *`), validates `Host` headers against loopback/configured hosts to defeat DNS rebinding, rejects foreign or cross-port browser `Origin` headers with `403 Forbidden`, and requires both `X-HookGuard-Request: 1` and `Content-Type: application/json` on all mutating `/api/*` requests to defeat cross-site CSRF.

## Reporting a Vulnerability

If you discover a security vulnerability, rule bypass (such as symlink traversal, shell quoting/obfuscation bypass, or Secret DLP evasion), local dashboard CSRF/DNS-rebinding flaw, or config self-tampering issue in **HookGuard**, please report it **privately** rather than opening a public issue:

- **GitHub Security Advisories (preferred):** [Report a vulnerability privately](https://github.com/hediem/HookGuard/security/advisories/new)

Please include:
1. Affected HookGuard version (`hookguard --version`) and Node.js version.
2. Operating system and AI coding agent adapter (e.g., Claude Code, Antigravity, Cursor, Codex CLI).
3. A minimal reproduction command, hook payload, HTTP request, or `hookguard.yaml` snippet.
4. Expected vs. actual decision (`allow` / `warn` / `block` or HTTP status).

### Response Timeline

- **Initial acknowledgment:** within 48 hours.
- **Triage & patch target:** critical bypasses are prioritized for a prompt patch release (typically within 3–7 days) with regression tests and provenance-signed npm publication.

## Security Design Notes

- HookGuard executes locally with zero cloud telemetry or external API calls on the hot path.
- All npm releases are published from GitHub Actions using **npm OIDC Trusted Publishing** with Sigstore provenance attestations.
- If a credential was ever committed to Git history or printed by an agent, blocking future reads does not undo exposure—always **rotate the affected credential** immediately.

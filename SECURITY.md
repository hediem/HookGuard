# Security Policy

## Supported Versions

Security fixes are actively released on the latest `0.4.x` minor line:

| Version | Supported |
| :--- | :---: |
| `0.4.x` | Yes |
| `< 0.4.0` | No |

## Reporting a Vulnerability

If you discover a security vulnerability, rule bypass (such as symlink traversal, shell quoting/obfuscation bypass, or Secret DLP evasion), or config tampering issue in **HookGuard**, please report it **privately** rather than opening a public issue:

- **GitHub Security Advisories (preferred):** [Report a vulnerability privately](https://github.com/hediem/HookGuard/security/advisories/new)

Please include:
1. Affected HookGuard version (`hookguard --version`) and Node.js version.
2. Operating system and AI coding agent adapter (e.g., Claude Code, Cursor, Codex CLI, Antigravity).
3. A minimal reproduction command, hook payload, or `hookguard.yaml` snippet.
4. Expected vs. actual decision (`allow` / `warn` / `block`).

### Response Timeline

- **Initial acknowledgment:** within 48 hours.
- **Triage & patch target:** critical bypasses are prioritized for a prompt patch release (typically within 3–7 days) with regression tests and provenance-signed npm publication.

## Security Design Notes

- HookGuard executes locally with zero cloud telemetry or external API calls on the hot path (`<50ms`).
- All npm releases are published from GitHub Actions using **npm OIDC Trusted Publishing** with Sigstore provenance attestations.
- If a credential was ever committed to Git history or printed by an agent, blocking future reads does not undo exposure—always **rotate the affected credential** immediately.

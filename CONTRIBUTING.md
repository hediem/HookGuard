# Contributing to HookGuard

Thank you for your interest in contributing to **HookGuard**!

## Development Setup

Requirements:
- Node.js >= 22.5 (for native `node:sqlite`)
- pnpm >= 10

```bash
pnpm install
pnpm --dir web install
pnpm build
pnpm test
```

## Project Layout

- `src/adapters/` — Agent-specific hook adapters (`claude-code`, `antigravity`, `cursor`, `codex`, `generic`)
- `src/config/` — Zod config schema, defaults, and hierarchical `hookguard.yaml` loader
- `src/engine/` — Security rule engine, loop/thrashing detector, and session budget evaluator
- `src/storage/` — Native `node:sqlite` (WAL mode) schema and repository
- `src/commands/` — CLI subcommands (`init`, `check`, `log`, `status`, `ui`)
- `src/server/` — Lightweight local HTTP API + static dashboard server
- `web/` — React + Vite + Tailwind CSS local dashboard (builds into `dist/ui/`)
- `tests/` — Vitest unit, storage, server, and CLI E2E tests

## Adding a New Agent Adapter

1. Add the new agent name to `AgentType` in `src/adapters/types.ts`.
2. Create `src/adapters/<agent>.ts` implementing `HookAdapter` (`matches`, `parse`, `formatPreToolResponse`, `formatPostToolResponse`).
3. Register the adapter in `src/adapters/detect.ts` and `src/cli.ts`.
4. Add hook installation logic in `src/commands/init.ts`.
5. Add unit tests in `tests/adapters.test.ts` and `tests/init.test.ts`.

## Pull Request Checklist

- All code, comments, CLI messages, and docs are in English.
- `pnpm typecheck`, `pnpm build`, and `pnpm test` pass with zero errors.
- Keep the `hookguard check` hot path under 50ms (avoid heavy top-level imports or spawning subprocesses).

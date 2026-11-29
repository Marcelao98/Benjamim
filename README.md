# Benjamim

A reusable base that connects **one chat interface** to **any coding agent** installed on the
local machine (OpenCode, Codex CLI, Claude Code, …) through a single entry point, using the
[Agent Client Protocol (ACP)](https://agentclientprotocol.com) as the common language.

> Status: Phase 0 — foundation. Nothing usable yet. See [`BENJAMIM_SPEC.md`](./BENJAMIM_SPEC.md).

## Packages

| Package                 | Role                                                  |
| ----------------------- | ----------------------------------------------------- |
| `@benjamim/core`        | Public contracts, zod schemas, WS protocol, reducer   |
| `@benjamim/adapter-acp` | `AgentAdapter` implementation over the ACP SDK        |
| `@benjamim/server`      | Local gateway (127.0.0.1): processes, sessions, WS    |
| `@benjamim/ui`          | Embeddable React chat (`<ChatPanel />`) and hooks     |

Dependency direction: `core` ← `adapter-acp` ← `server`; `ui` depends only on `core`.

## Requirements

- Node >= 22
- pnpm 10

## Development

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Docs

- [`docs/DECISIONS.md`](./docs/DECISIONS.md) — architecture decision log

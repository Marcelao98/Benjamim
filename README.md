# Benjamim

Like a power-strip adapter: **one chat interface, any coding agent on your machine.** Benjamim
runs OpenCode, Codex CLI, Claude Code (or any agent that speaks the
[Agent Client Protocol](https://agentclientprotocol.com)) behind a local gateway, and gives you an
embeddable React chat to talk to them — streaming, tool calls with diffs, permission prompts,
cancel, history that survives reloads, and switching agents mid-conversation.

## Quick start

Requirements: Node ≥ 22, pnpm 10, and at least one agent CLI already logged in.

```sh
pnpm install
cp agents.example.json agents.json     # edit server.allowedRoots to your projects folder
pnpm build
node packages/server/dist/cli.js doctor # checks Node, the agent CLIs and runs `initialize` on each
pnpm dev                               # builds everything, starts the gateway + playground
```

`pnpm dev` prints a link like `http://127.0.0.1:7777/#token=…`. Open it, pick an agent, type the
project folder, and chat.

## Use `<ChatPanel>` in another project

```sh
pnpm pack:local   # in this repo: writes .packs/benjamim-{core,ui,…}-0.1.0.tgz
```

In your Vite + React app:

```sh
npm install /path/to/benjamim/.packs/benjamim-core-0.1.0.tgz /path/to/benjamim/.packs/benjamim-ui-0.1.0.tgz
```

```jsx
import '@benjamim/ui/styles.css';
import { ChatPanel } from '@benjamim/ui';
import { createRoot } from 'react-dom/client';

// Open as: http://127.0.0.1:5173/#token=<token printed by `benjamim dev`>
const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';

createRoot(document.getElementById('root')).render(
  <div style={{ height: '100vh', padding: 16, boxSizing: 'border-box' }}>
    <ChatPanel serverUrl="http://127.0.0.1:7777" token={token} defaultAgentId="opencode" />
  </div>,
);
```

That is the whole of [`examples/minimal-embed`](./examples/minimal-embed). Keep the gateway
running (`node packages/server/dist/cli.js dev`); any `http://localhost:*` or
`http://127.0.0.1:*` page is an allowed origin.

`ChatPanel` props: `serverUrl`, `token`, `defaultAgentId?`, `cwd?` (asked in the panel when
omitted), `onEvent?` (every `AgentEvent`), `className?`.

**Theming:** override CSS variables on the panel or any ancestor — `--bj-bg`, `--bj-fg`,
`--bj-muted`, `--bj-surface`, `--bj-border`, `--bj-accent`, `--bj-accent-fg`, `--bj-danger`,
`--bj-success`, `--bj-warning`, `--bj-added`, `--bj-removed`, `--bj-radius`, `--bj-font`,
`--bj-mono`, `--bj-font-size`.

**Going headless:** wrap your own UI in `<BenjamimProvider serverUrl token>` and use
`useBenjamim()`, `useAgents()`, `useSession(id)`, `usePermissions(id)`, `useConnection()`, or the
pieces (`MessageList`, `Message`, `ToolCallCard`, `DiffView`, `PlanView`, `PermissionPrompt`,
`Composer`, `AgentSwitcher`, `StatusBadge`). Without React, `BenjamimClient` speaks the WebSocket
protocol directly; message schemas live in `@benjamim/core/protocol`.

## Packages

| Package                 | Role |
| ----------------------- | ---- |
| `@benjamim/core`        | Contracts (`AgentAdapter`, `AgentEvent`), zod schemas, WS protocol, chat reducer |
| `@benjamim/adapter-acp` | `AgentAdapter` over the ACP SDK (stdio JSON-RPC) |
| `@benjamim/server`      | Gateway on 127.0.0.1: agent processes, sessions, history, permissions; `benjamim` CLI |
| `@benjamim/ui`          | `<ChatPanel>`, hooks, components, WebSocket client |
| `apps/playground`       | Vite app served by `pnpm dev` |

## CLI

```
benjamim dev    [--config agents.json] [--port 7777] [--ui <dir>]
benjamim doctor [--config agents.json] [--no-initialize]
```

Config is read from `--config`, else `./agents.json`, else `~/.benjamim/agents.json`. Sessions are
stored in `~/.benjamim/sessions/` (override the base with `BENJAMIM_HOME`). Set `BENJAMIM_TOKEN`
for a fixed token and `BENJAMIM_LOG_LEVEL=debug` to see agent stderr.

## Development

```sh
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm coverage
node scripts/spike.ts <agentId>          # raw ACP spike (no Benjamim code)
node scripts/ws-client.ts <agentId> "…"  # protocol client against a running gateway
```

## Docs

- [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — design, turn flow, threat model, security checklist
- [`docs/ADDING_AN_AGENT.md`](./docs/ADDING_AN_AGENT.md) — new ACP agents and new adapters
- [`docs/DECISIONS.md`](./docs/DECISIONS.md) — decision log and findings per phase
- [`BENJAMIM_SPEC.md`](./BENJAMIM_SPEC.md) — the original specification

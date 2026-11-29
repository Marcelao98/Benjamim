# Decisions

Short ADR log. One entry per non-obvious decision. Newest at the bottom.

---

## ADR-001 — TypeScript 6.0 instead of 7.0

- **Date:** 2026-11-29
- **Context:** `typescript@latest` is 7.0.2, the native (Go) compiler. Its package no longer
  exposes the classic JavaScript compiler API (only `unstable/*` entry points). tsup generates
  `.d.ts` files through that classic API.
- **Decision:** pin `typescript@~6.0.3`, the last release with the classic API.
- **Revisit when:** tsup (or a replacement) supports declaration emit with TypeScript 7.

## ADR-002 — Biome does not format Markdown

- **Date:** 2026-11-29
- **Context:** Biome 2.6 formats Markdown and would rewrite the spec's tables and code blocks.
- **Decision:** `biome.json` excludes `**/*.md`. Biome covers TS/JS/JSON/CSS only.

## ADR-003 — `agents.json` is not committed

- **Date:** 2026-11-29
- **Context:** the real config holds machine-specific paths (`allowedRoots`) and may hold `env`
  values.
- **Decision:** `agents.json` is in `.gitignore`; `agents.example.json` is the tracked template.

## ADR-004 — pnpm build-script allowlist

- **Date:** 2026-11-29
- **Context:** pnpm 10 blocks dependency install scripts by default.
- **Decision:** only `esbuild` (needed by tsup/Vite) is allowed, via `onlyBuiltDependencies` in
  `pnpm-workspace.yaml`. Any new entry must be justified here.

## ADR-005 — `ui` uses bundler module resolution

- **Date:** 2026-11-29
- **Context:** `core`, `adapter-acp` and `server` run on Node and use `NodeNext`. `ui` is consumed
  by bundlers (Vite) and needs DOM types and JSX.
- **Decision:** `packages/ui/tsconfig.json` overrides `module: ESNext`, `moduleResolution:
  Bundler`, `jsx: react-jsx` and adds the DOM libs.

## ADR-006 — Vitest projects from the root

- **Date:** 2026-11-29
- **Decision:** a single root `vitest.config.ts` with `projects: ['packages/*']` and
  `passWithNoTests`. Packages add their own `vitest.config.ts` only if they need a different
  environment (e.g. `jsdom` for `ui`).

## ADR-007 — Renamed ACP adapter packages (resolves Q-001)

- **Date:** 2026-11-29
- **Context:** `@zed-industries/codex-acp` and `@zed-industries/claude-agent-acp` are deprecated on
  npm in favour of `@agentclientprotocol/codex-acp` and `@agentclientprotocol/claude-agent-acp`.
- **Decision:** `agents.example.json` uses the `@agentclientprotocol/*` packages pinned to
  `codex-acp@2.12.1` and `claude-agent-acp@0.113.0` (owner said to proceed).

## ADR-008 — Spike runs on Node type stripping

- **Context:** Node 22.23 runs `.ts` files natively (erasable syntax only).
- **Decision:** `scripts/*.ts` run with plain `node`, no `tsx`. A root `tsconfig.json` with
  `erasableSyntaxOnly` typechecks them as part of `pnpm typecheck`.

## ADR-009 — Minimal ACP client capabilities

- **Decision:** the client declares `fs.readTextFile: false`, `fs.writeTextFile: false`,
  `terminal: false`. Agents use their own built-in tools; Benjamim never executes file or shell
  operations on an agent's behalf in v1. This keeps the gateway's attack surface to "spawn the
  configured command" only.

## Spike findings — OpenCode 1.19.5 (2026-11-29)

- `opencode acp` speaks ACP protocol v1 over stdio. `initialize` takes ~1.2 s.
- Works **without** `opencode auth login`: it falls back to its free default model. It still
  advertises an `opencode-login` auth method (terminal login, not automatable).
- `loadSession: true`, `image: true`, session close/fork/list/resume supported.
- `session/new` returns **no `modes`**; mode and model come as `configOptions` with categories
  `mode` and `model` (set via `session/set_config_option`, not `session/set_mode`).
- Extra updates seen: `available_commands_update`, `usage_update` (ignored by Benjamim v1).
- `session/cancel` during streaming resolves the prompt with `stopReason: cancelled` in ~60 ms.
- Process exits cleanly on SIGTERM.

## Spike findings — Codex via `@agentclientprotocol/codex-acp@2.12.1` (2026-11-29)

- `npx -y` cold start: ~30 s until `initialize` answers (package download). Warm runs are fast.
  The `initialize` timeout in the adapter must account for this.
- Auth methods: `api-key` (OpenAI) and `chat-gpt`. The local `codex` login (ChatGPT) is reused;
  no `authenticate` call was needed.
- `session/new` returns both `modes` (`read-only`, `workspace-write`, `agent`,
  `agent-full-access`) and `configOptions` (`model`, `reasoning_effort`, `mode`,
  `collaboration_mode`).
- **Owner's account hit the Codex usage limit** (resets 2026-12-08). The failure shape matters:
  the agent first streams the limit text as an `agent_message_chunk`, then `session/prompt`
  rejects with JSON-RPC `-32603` and `data.codexErrorInfo: "usageLimitExceeded"`.
  → The adapter must turn a rejected prompt into an `error` event followed by a synthetic
  `turn_end`, so the stream always terminates (see ADR-010).

## Spike findings — Claude Code via `@agentclientprotocol/claude-agent-acp@0.113.0` (2026-11-29)

- `npx -y` cold start ~33 s; `session/new` ~2.3 s (spawns the Claude Agent SDK).
- `authMethods: []`: uses the existing local Claude Code login.
- `modes`: `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`. `configOptions`:
  `model`, `effort`, `fast`, `mode`.
- Streams text in small chunks; cancel resolves with `cancelled` in ~65 ms; exits with code 0.
- Logs verbosely to stderr (`[session/create] ...`) — captured at debug level by the server.

## ADR-010 — A turn always ends with `turn_end`

- **Context:** agents can reject `session/prompt` (usage limit, crash) instead of returning a
  `stopReason`. The `AgentAdapter.prompt` contract says the iterable ends in `turn_end`.
- **Decision:** on rejection the adapter yields `error { code, message }` and then
  `turn_end { stopReason: 'refusal' }` if the agent was not cancelled, or `'cancelled'` if it
  was. The UI therefore never stays "busy" forever.

## ADR-011 — Modes and models from `configOptions`

- **Context:** ACP v1 exposes modes through `modes` (optional) and, more recently, through
  `configOptions` with `category: 'mode' | 'model'`. OpenCode sends only `configOptions`.
- **Decision:** the adapter builds `AgentCapabilities.modes/models` from `configOptions` first,
  falling back to `modes`. `setMode`/`setModel` call `session/set_config_option` when the option
  exists, else `session/set_mode` for modes. Because these lists only exist after
  `session/new`, the adapter fills them in after the first session.

## ADR-012 — Additive extensions to the WS protocol (spec §6)

- **Context:** a few things in §6 have no message to carry them.
- **Decision (additive only; no spec message was renamed or removed):**
  - every message may carry an optional `reqId`; the server echoes it on direct replies and
    errors, so clients can correlate `session.create` → `session.created`.
  - `hello` carries `protocolVersion`; `hello.ok` returns it. Mismatch → `hello.denied`.
  - `sessions { sessions }` answers `session.list` (spec lists the request but no reply).
  - `session.item { sessionId, item }` carries transcript entries that are not `AgentEvent`s:
    the user prompt, `agent_switched` and `permission_resolved`.
  - `error` may carry `sessionId`.
  - `permission.respond.optionId` accepts any string; `'cancelled'` is the reserved value.

## ADR-013 — One transcript format: `HistoryItem`

- **Decision:** the JSONL history and the UI state are both built from `HistoryItem`
  (`user` | `event` | `agent_switched` | `permission_resolved`). `reduceChat` in `core` is the
  single reducer for live streams and for replay on reconnect, so both paths behave the same.
- Agent-level `status` events are not written to session history.

## ADR-014 — Benjamim session ids ≠ agent session ids

- **Decision:** the server issues its own session id (stable across agent switches) and maps it
  to the current agent's ACP session id. Events leaving the server carry the Benjamim id.

## ADR-015 — Layer rules enforced by a script

- **Decision:** `scripts/check-deps.ts` (part of `pnpm lint`) checks each package's declared
  dependencies and every bare import in `src/` against spec §4. Cheaper than
  `dependency-cruiser` and enough for four packages. `server` may also use `zod` directly.

---

## Open questions (awaiting owner approval)

### Q-001 — ACP adapter packages were renamed (resolved by ADR-007)

On 2026-11-29 `npm view` shows both packages listed in spec §3/§11 as **deprecated**:

| Spec                               | Status                | Replacement                                 |
| ---------------------------------- | --------------------- | ------------------------------------------- |
| `@zed-industries/codex-acp`        | deprecated (0.16.0)   | `@agentclientprotocol/codex-acp` (2.12.1)   |
| `@zed-industries/claude-agent-acp` | deprecated (0.23.1)   | `@agentclientprotocol/claude-agent-acp` (0.113.0) |

Proposal: use the `@agentclientprotocol/*` packages (pinned versions) in `agents.example.json`.

### Q-002 — OpenCode has no credentials

`opencode auth list` reports 0 credentials. `opencode auth login` must be run by the owner before
the Phase 1 spike (spec §16: login is not automated in v1). **Update:** not required for the free
default model (see spike findings); only needed for paid providers.

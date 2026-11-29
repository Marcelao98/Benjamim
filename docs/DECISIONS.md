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

## ADR-016 — Server shape

- **Registry + supervisor in one class** (`AgentRegistry`): lazy start on first use, restart
  with backoff `[500, 1000, 2000]` ms (max 3), crash counter resets after 30 s of uptime.
  Agents run in their own **process group** (`detached`) and are killed by group, so `npx`
  wrappers and their grandchildren never survive the gateway.
- **History is the source of truth.** `HistoryStore` writes `<id>.jsonl` (buffered 50 ms) and
  `<id>.meta.json` (atomic rename) under `~/.benjamim/sessions/` (dir `0700`, files `0600`).
  Loaded sessions also keep their items in memory so `session.open` can snapshot and subscribe
  in the same tick (no lost or duplicated events on reconnect).
- A session loaded from disk that was mid-turn gets `error{interrupted}` + `turn_end`.
- After an agent restart the session first tries `session/load`; if that fails it creates a new
  agent session and records `error{context_reset}` so the UI can say so.
- `prompt.cancel` cancels the running turn only; queued prompts still run.
- **Permissions:** expire after `permissionTimeoutMs` (default 5 min) as `cancelled`; when no
  authenticated client is connected for 15 s, all pending requests are cancelled (a page reload
  is shorter than that, so reloading keeps the prompt). Options are validated against what the
  agent offered.
- **Transport:** token compared in constant time; 10 failed `hello` per minute lock `hello` out;
  30 msg/s per connection (burst 60); 1 MB max payload; `hello` must arrive within 5 s.
  `Host` must be a loopback name (DNS-rebinding guard); `Origin` checked against the allowlist,
  and a missing `Origin` (non-browser clients) is accepted because the token is still required.
- **Token delivery to the UI:** `benjamim dev --ui <dir>` prints `http://127.0.0.1:<port>/#token=…`.
  The fragment is never sent over HTTP, so no endpoint ever serves the token.
- `/healthz` is unauthenticated and returns only version and agent states.

## Acceptance findings — Phase 4 (2026-11-29)

- **Permissions depend on the agent's own policy.** By default OpenCode runs `bash` without
  asking, and Claude Code inherits `defaultMode` from `~/.claude/settings.json`. Benjamim forwards
  every request it receives, but cannot force an agent to ask. Ways to get prompts:
  - OpenCode: `"env": { "OPENCODE_CONFIG": "/path/opencode.json" }` with
    `{"permission": {"bash": "ask", "edit": "ask"}}`. A per-project `opencode.json` in the session
    cwd is **not** picked up, because the process starts in the gateway's cwd.
  - Claude Code: create the session with `mode: "default"`.
- Option ids differ per agent (`once`/`always`/`reject` for OpenCode, `allow-once`/
  `allow-with-updates`/`reject` for Claude); only `kind` is stable, which is what the UI uses.

## ADR-017 — UI build and styling

- **CSS modules via esbuild `local-css`.** tsup's own CSS plugin ignores per-extension loaders
  except `loader['.css']`, so the `ui` package sets `.css → local-css` (all of its CSS is a
  module). Classes ship scoped as `ui_*` in `@benjamim/ui/styles.css`; theming is only through
  `--bj-*` variables, never through class names.
- **No Markdown dependency.** `ui` may depend only on `core` and `react` (spec §4), so it has a
  small Markdown-subset renderer that emits React elements. Raw HTML is never interpreted and
  links are kept only for `http(s):`/`mailto:`.
- **State:** a tiny external store + `useSyncExternalStore` instead of Zustand (no extra
  dependency). Sessions are separate objects, and chat items keep their identity unless they
  change, so a streaming delta re-renders one `<Message>` only.
- `ChatPanel` remembers the open session (and the last cwd) in `localStorage`, keyed by server
  URL, and reopens it after a reload.

## ADR-018 — Tool metadata upserts and the permission diff

- **Context (seen with OpenCode):** `tool_call` arrives with a generic title (`edit`) and empty
  input; the real title, locations and input come later in `tool_call_update`. The diff of an
  edit is in the permission request's `toolCall.content`, and the contract's `tool_update` only
  has `status`/`content`.
- **Decision (no contract change):** when an update changes title, kind, locations or input,
  the adapter re-sends a `tool_call` for the same id; the reducer treats it as an upsert that
  keeps the content already received. Before a `permission_request`, the adapter emits the
  request's tool metadata and content, so **the user sees the diff before approving**.
- Turns ending with something other than `end_turn` add a `stopped` chat item ("Stopped").

## Acceptance findings — Phase 6 (2026-11-29)

- Replay OpenCode → Claude Code: Claude answered with the secret word and project name given
  only to OpenCode. Summary Claude Code → OpenCode: OpenCode answered correctly from the summary.
- Codex replay could not be demonstrated: the owner's Codex account is over its usage limit until
  2026-12-08. The switch itself works; the limit error is shown in the transcript and the turn
  ends cleanly. **Re-run the Codex part after the limit resets.**
- Two UI races found and fixed: a switch context turn has no user message, so "busy" now also
  follows turn activity and `agent_switched` (replay/summary); and while the server is getting a
  summary from the old agent (before the marker exists) the panel shows "Switching to X…" and
  blocks input.

## ADR-019 — Local distribution with `pnpm pack`

- **Context:** packages use `workspace:*`, which a project outside the monorepo cannot resolve via
  `file:` links to the source folders.
- **Decision:** `pnpm pack:local` builds and packs every package into `.packs/*.tgz`; pnpm rewrites
  `workspace:*` to `0.1.0`. Consumers install the tarballs (`core` + `ui` for the UI). Packages stay
  `private` until npm publishing (roadmap).
- **Verified 2026-11-29:** `examples/minimal-embed` copied outside the repo, installed with `npm`
  from the tarballs, `vite dev` → chatted with OpenCode in a headless Chrome. Integration code:
  12 lines.

## ADR-020 — Typecheck and tests run against sources, not `dist/`

- **Context:** a clean checkout failed `pnpm typecheck` until `pnpm build` had produced the
  sibling packages' `.d.ts` files.
- **Decision:** each package export has a custom `@benjamim/source` condition pointing at
  `src/`, enabled through `customConditions` in `tsconfig.base.json`; Vitest aliases the packages
  to their sources. Runtime (Node, Vite builds, consumers) still uses `dist/`. The spec's CI order
  (`lint → typecheck → test → build`) now passes from a clean clone.
- Root scripts run on Node type stripping, so source they reach must stay erasable (no parameter
  properties in `core`/`adapter-acp`).

---

## Open questions (awaiting owner approval)

### Q-001 — ACP adapter packages were renamed (resolved by ADR-007)

On 2026-11-29 `npm view` shows both packages listed in spec §3/§11 as **deprecated**:

| Spec                               | Status                | Replacement                                 |
| ---------------------------------- | --------------------- | ------------------------------------------- |
| `@zed-industries/codex-acp`        | deprecated (0.16.0)   | `@agentclientprotocol/codex-acp` (2.12.1)   |
| `@zed-industries/claude-agent-acp` | deprecated (0.23.1)   | `@agentclientprotocol/claude-agent-acp` (0.113.0) |

Proposal: use the `@agentclientprotocol/*` packages (pinned versions) in `agents.example.json`.

### Q-002 — OpenCode has no credentials (informational)

`opencode auth list` reports 0 credentials. `opencode auth login` must be run by the owner before
the Phase 1 spike (spec §16: login is not automated in v1). **Update:** not required for the free
default model (see spike findings); only needed for paid providers.

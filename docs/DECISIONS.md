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

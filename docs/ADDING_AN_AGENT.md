# Adding an agent

## Agents that speak ACP: edit `agents.json`

Any agent with an [ACP](https://agentclientprotocol.com) server over stdio is one JSON object away:

```json
{
  "id": "my-agent",
  "label": "My Agent",
  "kind": "acp",
  "command": "my-agent",
  "args": ["acp"]
}
```

| Field     | Meaning |
| --------- | ------- |
| `id`      | Lowercase letters, digits, `-`, `_` (max 64). Used in the protocol, not shown to users. |
| `label`   | Name shown in the UI. |
| `kind`    | `"acp"` (the only kind in v1). |
| `command` | Executable, resolved on the gateway's `PATH`. |
| `args`    | Arguments. For npm-distributed adapters use `npx` with `-y` and **a pinned version**. |
| `env`     | Extra environment for this agent only (e.g. `OPENCODE_CONFIG`). |
| `cwd`     | Working directory of the *process* (sessions get their own cwd). |
| `enabled` | `false` hides the agent without deleting it. |

Then check it:

```sh
node packages/server/dist/cli.js doctor   # runs a real `initialize` against every enabled agent
```

Things to know:

- **Environment.** Agents inherit only an allowlist (`PATH`, `HOME`, locale, XDG dirs, proxy
  and CA variables — see `packages/server/src/env.ts`). If an agent needs an API key from your
  shell, add its name to `server.envAllowlist` or set it in the agent's `env`.
- **Login.** Benjamim does not automate login. Log in once with the agent's own CLI
  (`opencode auth login`, `codex login`, `claude`), then the ACP adapter reuses it.
- **Permissions.** Benjamim shows every permission request the agent sends, but the agent decides
  when to ask. OpenCode needs `{"permission": {"bash": "ask", "edit": "ask"}}` in a config passed
  through `"env": {"OPENCODE_CONFIG": "/path/opencode.json"}`; Claude Code follows its session mode
  (`default` asks), otherwise your `~/.claude/settings.json` `defaultMode`.
- **Cold starts.** `npx -y` downloads the adapter on first use (~30 s). `initialize` waits up to
  120 s. Installing the adapter globally and pointing `command` at it removes the delay.

## Agents that do not speak ACP: write an adapter

Everything above the adapter only knows the `AgentAdapter` interface from `@benjamim/core`:

```ts
export interface AgentAdapter {
  readonly id: string;
  start(): Promise<AgentCapabilities>;
  newSession(opts: { cwd: string; mode?: string; model?: string }): Promise<{ sessionId: string }>;
  loadSession?(opts: { sessionId: string; cwd: string }): Promise<void>;
  prompt(sessionId: string, input: PromptInput): AsyncIterable<AgentEvent>; // must end with turn_end
  cancel(sessionId: string): Promise<void>;
  respondPermission(requestId: string, optionId: string | 'cancelled'): void;
  setMode?(sessionId: string, modeId: string): Promise<void>;
  setModel?(sessionId: string, modelId: string): Promise<void>;
  stop(): Promise<void>;
}
```

Rules an adapter must follow (the ACP adapter is the reference, `packages/adapter-acp`):

1. **Translate inside the adapter.** Native types never leave it; emit only `AgentEvent`s.
2. **Every turn ends with exactly one `turn_end`,** also on errors and crashes: emit
   `error { code, message }` first, then `turn_end`.
3. **One turn per session at a time;** the server queues, the adapter may reject a second one.
4. **Permissions round-trip by `requestId`:** emit `permission_request` with the options the
   backend offers and block the tool until `respondPermission` is called. Cancelled turns answer
   pending requests with `cancelled`.
5. **`message_delta.messageId`** groups chunks into one message; start a new id when text resumes
   after a tool call so it renders below it.
6. **`tool_call` may be re-sent** for the same id to update title, kind, locations or input; the
   UI keeps the content it already has.
7. **`stop()` leaves no processes behind** (kill the whole process group).

A new adapter kind (for example the roadmap's `openai-compat` or `command`) also needs:

1. A new package `packages/adapter-<kind>` depending only on `@benjamim/core` (+ its client
   library), added to the rules in `scripts/check-deps.ts`.
2. The new value in `agentConfigSchema.kind` (`packages/core/src/config.ts`) — a public contract
   change, so record it in `docs/DECISIONS.md`.
3. A branch in `AgentRegistry.start` (`packages/server/src/registry.ts`) that builds the right
   adapter for `config.kind`. The registry currently constructs `AcpAdapter` directly because
   `acp` is the only kind.
4. Tests with a fake backend, like `packages/adapter-acp/test/fake-agent.ts`.

# Architecture

Benjamim connects one chat UI to any coding agent on the machine through a local gateway. Agents
speak the [Agent Client Protocol](https://agentclientprotocol.com) (ACP); the UI speaks the
Benjamim WebSocket protocol. Neither side knows the other's details.

```
┌──────────────────────────────────────────────────────────────────┐
│ Apps: apps/playground, examples/minimal-embed, your project      │
│   <ChatPanel/> (@benjamim/ui)  or  any client of the WS protocol │
└───────────────▲──────────────────────────────────────────────────┘
                │ WebSocket  ws://127.0.0.1:7777/ws   (core/protocol)
┌───────────────┴──────────────────────────────────────────────────┐
│ @benjamim/server — gateway on loopback only                      │
│   gateway.ts    HTTP + WS, token, Origin/Host checks, rate limit │
│   registry.ts   agents.json → lazy start, supervised restarts    │
│   sessions.ts   sessions, one-turn-at-a-time queue, cancel,      │
│                 rehydration, agent switch (switch.ts)            │
│   history.ts    ~/.benjamim/sessions/<id>.jsonl + .meta.json     │
│   permissions.ts pending requests, expiry, cancel when UI is gone│
└───────────────▲──────────────────────────────────────────────────┘
                │ AgentAdapter (core/adapter.ts)
┌───────────────┴──────────────────────────────────────────────────┐
│ @benjamim/adapter-acp — ACP client over stdio (JSON-RPC, NDJSON) │
│   translate.ts  ACP types → AgentEvent (SDK types stop here)     │
└───────────────▲──────────────────────────────────────────────────┘
                │ stdio, own process group per agent
      opencode acp   codex-acp (npx)   claude-agent-acp (npx)   …
```

`@benjamim/core` sits under everything: contracts (`AgentAdapter`, `AgentEvent`), zod schemas for
config and every WS message, the `HistoryItem` transcript format and `reduceChat`, the reducer
shared by the server (repairing histories) and the UI (rendering). Layering is enforced by
`scripts/check-deps.ts` in `pnpm lint`:

| Package       | May depend on                                        |
| ------------- | ---------------------------------------------------- |
| `core`        | `zod`                                                |
| `adapter-acp` | `core`, `@agentclientprotocol/sdk`                   |
| `server`      | `core`, `adapter-acp`, `fastify`, `@fastify/websocket`, `pino`, `zod` |
| `ui`          | `core`, `react` (peer)                               |

## A turn, end to end

1. UI sends `prompt.send { sessionId, text }`.
2. `SessionManager` appends a `user` item (persisted, broadcast as `session.item`) and queues the
   prompt. Only one turn runs per session.
3. The session's agent is started if needed (`AgentRegistry.get`) and its ACP session is
   re-established if the process restarted (`session/load`, else a new session + `context_reset`).
4. `AcpAdapter.prompt` sends `session/prompt` and turns each `session/update` into `AgentEvent`s.
5. Each event gets the Benjamim session id, is appended to the JSONL and sent as `event` to every
   client subscribed to the session.
6. A `permission_request` is parked in `PermissionBroker` until the UI answers, it expires, or no
   UI is connected for 15 s. The answer is recorded as `permission_resolved`.
7. The turn always ends with `turn_end`, also when the agent rejects or crashes (`error` first).

Reconnecting clients send `session.open` and get the full transcript (`session.history`) in the
same tick they are subscribed, then keep receiving live events — no gaps, no duplicates.

## Agent switch

`session.switchAgent { toAgentId, strategy }` keeps the Benjamim session id and its transcript and
binds it to a new ACP session on the target agent:

- `fresh` — nothing is sent.
- `replay` — the last 10 user turns as plain text (messages + one line per tool call, no tool
  output), wrapped in `<previous-conversation-context>`.
- `summary` — the old agent is asked for a short summary (that turn is not shown), and the summary
  is sent instead.

An `agent_switched` item marks the point in the transcript, and the UI states that the new agent
only has the text, not the previous agent's internal state.

## Threat model

**Assets:** the user's files and shell (agents can read, write and execute), API credentials in
the user's environment, and conversation history.

**Who can reach the gateway:**

| Actor                              | Can do                                   | Stopped by |
| ---------------------------------- | ---------------------------------------- | ---------- |
| Another machine on the network     | nothing                                  | listens on `127.0.0.1`/`::1` only (schema rejects other hosts) |
| A web page in the user's browser   | open a WebSocket to localhost            | `Origin` allowlist (403), token, `Host` check against DNS rebinding (421) |
| Local process of the same user     | connect to the port                      | token (constant-time compare; 10 failures/min lock `hello`) |
| A client holding the token         | create sessions, prompt, answer permissions, switch agents | only configured agents run; cwd must exist and be inside `allowedRoots`; no "approve all" |
| A compromised/misbehaving agent    | anything its own tools allow             | out of scope: Benjamim only relays. Agent permission policy (OpenCode `permission`, Claude `mode`) decides what it asks |

**What the gateway itself can do:** spawn the commands listed in `agents.json` — never a command,
argument or environment variable sent by a client — and read/write its own history directory
(`0700`/`0600`). It declares no `fs` or `terminal` capability to agents, so it never performs file
or shell operations on their behalf.

**Not defended:** another process running as the same OS user can read `~/.benjamim` and could read
the token from the gateway's terminal or environment; the same user can already run the agents
directly. Exposing the gateway beyond loopback (reverse proxy, tunnel) is unsupported and needs a
new review.

## Security review checklist (spec §10)

| Requirement | Status | Evidence |
| --- | --- | --- |
| Listen on loopback only | ✅ | `loopbackHostSchema` (`core/config.ts`); test `listens on loopback only`; `rejects non-loopback hosts` |
| Random token at start or `BENJAMIM_TOKEN`; required in `hello` | ✅ | `generateToken` (24 random bytes); tests `denies a wrong token`, `refuses requests before hello`, `closes sockets that never say hello` |
| `Origin` allowlist (default `http://localhost:*`, `http://127.0.0.1:*`) | ✅ | `originAllowed`; tests `rejects WebSocket upgrades from disallowed origins`, `accepts localhost origins` |
| Only commands from `agents.json`, never from the client | ✅ | no protocol message carries a command; `unknown_message` test sends `shell.exec` |
| `cwd` absolute, existing, inside `allowedRoots` | ✅ | `validateCwd` (realpath, so symlinks cannot escape); test `validates cwd` |
| Agent env = allowlist + declared `env`; no env in logs | ✅ | `buildAgentEnv`; logger redacts `env`, `token`, `apiKey`; checked: 0 token/env occurrences in a real run log |
| Logs never print token or keys | ✅ | pino `redact`; the token is printed once to the terminal (stderr) by `benjamim dev`, never to the JSON log |
| Every permission goes to the UI; no auto-approve | ✅ | `PermissionBroker`; options validated against those offered (`invalid_option` test); unanswered → `cancelled` |
| `allow_always` only when the user picks it, scoped to the session | ✅ | Benjamim forwards the chosen option; the agent applies its own scope |
| Threat model documented | ✅ | this file |

Extra hardening beyond §10: `Host` header check (DNS rebinding), per-connection rate limit, 1 MB
max WS payload, 5 s `hello` deadline, session ids validated before touching the filesystem, the UI
token passed in the URL fragment (never sent over HTTP), and Markdown rendered without raw HTML.

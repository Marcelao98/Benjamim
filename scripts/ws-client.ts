// Phase 4 acceptance client: talks to a running gateway over the Benjamim WS protocol.
// Usage: BENJAMIM_TOKEN=... node scripts/ws-client.ts <agentId> "<prompt>" [--approve|--deny] [--mode id] [--port 7777] [--cwd dir]
import { parseArgs } from 'node:util';
import { type ClientMessage, PROTOCOL_VERSION, parseServerMessage } from '@benjamim/core';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    approve: { type: 'boolean' },
    deny: { type: 'boolean' },
    port: { type: 'string', default: '7777' },
    cwd: { type: 'string', default: process.cwd() },
    mode: { type: 'string' },
  },
});
const [agentId, text] = positionals;
const token = process.env.BENJAMIM_TOKEN;
if (!agentId || !text || !token) {
  console.error(
    'usage: BENJAMIM_TOKEN=... node scripts/ws-client.ts <agentId> "<prompt>" [--approve|--deny]',
  );
  process.exit(2);
}

const t0 = Date.now();
const log = (...rest: unknown[]) =>
  console.log(`[${String(Date.now() - t0).padStart(6)}ms]`, ...rest);
const ws = new WebSocket(`ws://127.0.0.1:${values.port}/ws`);
const send = (m: ClientMessage) => ws.send(JSON.stringify(m));

ws.addEventListener('open', () =>
  send({ type: 'hello', token, clientVersion: 'ws-client', protocolVersion: PROTOCOL_VERSION }),
);
ws.addEventListener('close', (e) => {
  log('closed', e.code, e.reason);
  process.exit(process.exitCode ?? 0);
});
ws.addEventListener('message', (e) => {
  const parsed = parseServerMessage(String(e.data));
  if (!parsed.ok) return log('INVALID', parsed.message);
  const m = parsed.value;
  switch (m.type) {
    case 'hello.ok':
      log('hello.ok', m.serverVersion);
      send({
        type: 'session.create',
        agentId,
        cwd: values.cwd as string,
        ...(values.mode ? { mode: values.mode } : {}),
      });
      return;
    case 'session.created':
      log('session.created', m.sessionId, 'agent', m.agentId);
      send({ type: 'prompt.send', sessionId: m.sessionId, text });
      return;
    case 'event': {
      const ev = m.event;
      if (ev.type === 'message_delta' || ev.type === 'thought_delta') {
        log(ev.type, JSON.stringify(ev.text));
      } else if (ev.type === 'permission_request') {
        log(
          'permission_request',
          ev.title,
          ev.options.map((o) => `${o.optionId}:${o.kind}`).join(' '),
        );
        const kind = values.approve ? 'allow_once' : values.deny ? 'reject_once' : null;
        const option = ev.options.find((o) => o.kind === kind);
        const optionId = option?.optionId ?? 'cancelled';
        log('permission.respond', optionId);
        send({ type: 'permission.respond', requestId: ev.requestId, optionId });
      } else {
        log(ev.type, JSON.stringify(ev));
        if (ev.type === 'turn_end') ws.close();
      }
      return;
    }
    default:
      log(m.type, JSON.stringify(m));
      if (m.type === 'error' || m.type === 'hello.denied') {
        process.exitCode = 1;
        ws.close();
      }
  }
});

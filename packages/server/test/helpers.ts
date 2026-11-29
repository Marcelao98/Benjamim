import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type BenjamimConfig,
  benjamimConfigSchema,
  type ClientMessage,
  PROTOCOL_VERSION,
  parseServerMessage,
  type ServerMessage,
} from '@benjamim/core';
import pino from 'pino';
import WebSocket from 'ws';
import { createGateway, type Gateway, type GatewayOptions } from '../src/index.js';

export const FAKE_AGENT = fileURLToPath(
  new URL('../../adapter-acp/test/fake-agent.ts', import.meta.url),
);
export const TOKEN = 'test-token';

export function testConfig(server: Record<string, unknown> = {}): BenjamimConfig {
  return benjamimConfigSchema.parse({
    server,
    agents: [
      { id: 'fake', label: 'Fake', kind: 'acp', command: process.execPath, args: [FAKE_AGENT] },
      {
        id: 'fake2',
        label: 'Fake Two',
        kind: 'acp',
        command: process.execPath,
        args: [FAKE_AGENT],
      },
      { id: 'broken', label: 'Broken', kind: 'acp', command: '/nonexistent/agent' },
      { id: 'off', label: 'Off', kind: 'acp', command: 'nope', enabled: false },
    ],
  });
}

export async function startGateway(
  overrides: Partial<GatewayOptions> & { server?: Record<string, unknown> } = {},
): Promise<Gateway & { historyDir: string; cleanup: () => Promise<void> }> {
  const historyDir = overrides.historyDir ?? (await mkdtemp(join(tmpdir(), 'benjamim-test-')));
  const { server, ...rest } = overrides;
  const gateway = await createGateway({
    config: testConfig(server),
    token: TOKEN,
    port: 0,
    historyDir,
    logger: pino({ level: process.env.TEST_LOG_LEVEL ?? 'silent' }),
    restartBackoffMs: [50, 50, 50],
    ...rest,
  });
  return Object.assign(gateway, {
    historyDir,
    cleanup: async () => {
      await gateway.close();
      if (!overrides.historyDir) await rm(historyDir, { recursive: true, force: true });
    },
  });
}

export interface TestClient {
  ws: WebSocket;
  received: ServerMessage[];
  send(message: ClientMessage): void;
  /** Waits for the next message (after the ones already consumed) that matches. */
  next<T extends ServerMessage['type']>(
    type: T,
    where?: (m: Extract<ServerMessage, { type: T }>) => boolean,
    timeoutMs?: number,
  ): Promise<Extract<ServerMessage, { type: T }>>;
  closed: Promise<{ code: number; reason: string }>;
  close(): Promise<void>;
}

export async function connect(
  gateway: { port: number },
  options: { origin?: string; hello?: boolean; token?: string } = {},
): Promise<TestClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/ws`, {
    headers: options.origin ? { origin: options.origin } : {},
  });
  const received: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  let cursor = 0;
  ws.on('message', (data) => {
    const parsed = parseServerMessage(data.toString());
    if (!parsed.ok) throw new Error(`server sent an invalid message: ${parsed.message}`);
    received.push(parsed.value);
    for (const w of waiters.splice(0)) w();
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const client: TestClient = {
    ws,
    received,
    closed,
    send: (message) => ws.send(JSON.stringify(message)),
    next: (type, where, timeoutMs = 5000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `timed out waiting for ${type}; got ${JSON.stringify(received.slice(cursor))}`,
              ),
            ),
          timeoutMs,
        );
        const check = () => {
          for (let i = cursor; i < received.length; i += 1) {
            const m = received[i] as ServerMessage;
            if (m.type === type && (!where || where(m as never))) {
              cursor = i + 1;
              clearTimeout(timer);
              resolve(m as never);
              return;
            }
          }
          waiters.push(check);
        };
        check();
      }),
    close: async () => {
      ws.close();
      await closed;
    },
  };
  if (options.hello !== false) {
    client.send({
      type: 'hello',
      token: options.token ?? TOKEN,
      clientVersion: 'test',
      protocolVersion: PROTOCOL_VERSION,
    });
    await client.next('hello.ok');
  }
  return client;
}

/** Events of one session until (and including) its next turn_end. */
export async function untilTurnEnd(client: TestClient, sessionId: string) {
  await client.next(
    'event',
    (m) => m.event.type === 'turn_end' && 'sessionId' in m.event && m.event.sessionId === sessionId,
    10_000,
  );
  return client.received.filter(
    (m) => m.type === 'event' && 'sessionId' in m.event && m.event.sessionId === sessionId,
  );
}

export async function createSession(client: TestClient, agentId = 'fake', cwd = process.cwd()) {
  client.send({ type: 'session.create', agentId, cwd, reqId: `c-${Math.random()}` });
  const created = await client.next('session.created', undefined, 10_000);
  return created.sessionId;
}

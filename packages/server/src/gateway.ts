import { join } from 'node:path';
import {
  type BenjamimConfig,
  type ClientMessage,
  type HistoryItem,
  PROTOCOL_VERSION,
  parseClientMessage,
  type ServerMessage,
} from '@benjamim/core';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { benjamimHome } from './config.js';
import { BenjamimError, errorCode, errorMessage } from './errors.js';
import { HistoryStore } from './history.js';
import { createLogger, type Logger } from './logger.js';
import { PermissionBroker } from './permissions.js';
import { AgentRegistry } from './registry.js';
import {
  DEFAULT_ALLOWED_ORIGINS,
  FailureWindow,
  generateToken,
  hostAllowed,
  originAllowed,
  RateLimiter,
  tokensEqual,
} from './security.js';
import { SessionManager } from './sessions.js';
import { serveStatic } from './static.js';
import { SERVER_VERSION } from './version.js';

export interface GatewayOptions {
  config: BenjamimConfig;
  /** Defaults to `BENJAMIM_TOKEN` or a fresh random token. */
  token?: string;
  logger?: Logger;
  /** Defaults to `~/.benjamim/sessions`. */
  historyDir?: string;
  /** Serve this directory (a built UI) on `/`. */
  uiDir?: string;
  /** Overrides `config.server.port` (0 = random free port). */
  port?: number;
  env?: NodeJS.ProcessEnv;
  helloTimeoutMs?: number;
  /** How long pending permissions survive with no UI connected. */
  permissionGraceMs?: number;
  restartBackoffMs?: number[];
  initializeTimeoutMs?: number;
}

export interface Gateway {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly registry: AgentRegistry;
  readonly sessions: SessionManager;
  close(): Promise<void>;
}

interface Client {
  socket: WebSocket;
  authed: boolean;
  subscriptions: Set<string>;
  limiter: RateLimiter;
}

export async function createGateway(options: GatewayOptions): Promise<Gateway> {
  const { config } = options;
  const logger = options.logger ?? createLogger();
  const token = options.token ?? process.env.BENJAMIM_TOKEN ?? generateToken();
  const allowedOrigins = config.server.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const clients = new Set<Client>();
  const failures = new FailureWindow(10, 60_000);

  const send = (client: Client, message: ServerMessage) => {
    if (client.socket.readyState === client.socket.OPEN)
      client.socket.send(JSON.stringify(message));
  };
  const broadcastItem = (sessionId: string, item: HistoryItem) => {
    const message: ServerMessage =
      item.kind === 'event'
        ? { type: 'event', event: item.event }
        : { type: 'session.item', sessionId, item };
    for (const client of clients) if (client.subscriptions.has(sessionId)) send(client, message);
  };

  const history = new HistoryStore(
    options.historyDir ?? join(benjamimHome(), 'sessions'),
    (err, sessionId) => logger.error({ err, sessionId }, 'failed to write session history'),
  );
  await history.init();
  const broker = new PermissionBroker({
    timeoutMs: config.server.permissionTimeoutMs,
    onResolved: (sessionId, requestId, optionId) => {
      logger.info({ sessionId, requestId, optionId }, 'permission resolved');
      // Recorded through the session so it lands in the transcript too.
      void sessions.recordPermission(sessionId, requestId, optionId);
    },
  });
  const registry = new AgentRegistry({
    agents: config.agents,
    logger,
    ...(config.server.envAllowlist ? { envAllowlist: config.server.envAllowlist } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.restartBackoffMs ? { restartBackoffMs: options.restartBackoffMs } : {}),
    ...(options.initializeTimeoutMs ? { initializeTimeoutMs: options.initializeTimeoutMs } : {}),
    onStatus: (agentId, state) => {
      for (const client of clients) {
        if (client.authed)
          send(client, { type: 'event', event: { type: 'status', agentId, state } });
      }
    },
  });
  const sessions = new SessionManager({
    registry,
    history,
    broker,
    logger,
    allowedRoots: config.server.allowedRoots,
    turnTimeoutMs: config.server.turnTimeoutMs,
    onItem: broadcastItem,
  });

  const app: FastifyInstance = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  let port = 0;

  app.addHook('onRequest', async (request, reply) => {
    if (!hostAllowed(request.headers.host, port)) {
      logger.warn({ host: request.headers.host }, 'rejected request with non-loopback Host');
      return reply.code(421).send({ error: 'misdirected_request' });
    }
  });

  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  app.get('/healthz', async () => ({
    ok: true,
    version: SERVER_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    agents: registry.list().map((a) => ({ id: a.id, status: a.status })),
  }));

  app.get(
    '/ws',
    {
      websocket: true,
      preValidation: async (request, reply) => {
        if (!originAllowed(request.headers.origin, allowedOrigins)) {
          logger.warn(
            { origin: request.headers.origin },
            'rejected WebSocket from disallowed Origin',
          );
          return reply.code(403).send({ error: 'origin_not_allowed' });
        }
      },
    },
    (socket) => {
      const client: Client = {
        socket,
        authed: false,
        subscriptions: new Set(),
        limiter: new RateLimiter(30, 60),
      };
      clients.add(client);
      const helloTimer = setTimeout(() => {
        if (!client.authed) socket.close(4001, 'hello timeout');
      }, options.helloTimeoutMs ?? 5000);

      socket.on('message', (data) => {
        if (!client.limiter.take()) {
          send(client, { type: 'error', code: 'rate_limited', message: 'too many messages' });
          return;
        }
        const parsed = parseClientMessage(data.toString());
        if (!parsed.ok) {
          send(client, { type: 'error', code: parsed.code, message: parsed.message });
          return;
        }
        void handle(client, parsed.value).catch((err: unknown) => {
          const msg = parsed.value;
          logger.warn({ err, type: msg.type }, 'request failed');
          const reply: ServerMessage = {
            type: 'error',
            code: errorCode(err),
            message: errorMessage(err),
          };
          if (msg.reqId) reply.reqId = msg.reqId;
          if ('sessionId' in msg) reply.sessionId = msg.sessionId;
          send(client, reply);
        });
      });
      socket.on('close', () => {
        clearTimeout(helloTimer);
        clients.delete(client);
        broker.clientsChanged(
          [...clients].filter((c) => c.authed).length,
          options.permissionGraceMs ?? 15_000,
        );
      });
    },
  );

  async function handle(client: Client, msg: ClientMessage): Promise<void> {
    const reqId = msg.reqId ? { reqId: msg.reqId } : {};
    if (msg.type === 'hello') {
      if (failures.locked()) {
        send(client, {
          type: 'hello.denied',
          reason: 'too many failed attempts; try again later',
          ...reqId,
        });
        client.socket.close(4003, 'locked');
        return;
      }
      if (msg.protocolVersion !== PROTOCOL_VERSION) {
        send(client, {
          type: 'hello.denied',
          reason: `protocol ${msg.protocolVersion} not supported (server speaks ${PROTOCOL_VERSION})`,
          ...reqId,
        });
        client.socket.close(4002, 'protocol mismatch');
        return;
      }
      if (!tokensEqual(msg.token, token)) {
        failures.record();
        logger.warn('rejected hello with invalid token');
        send(client, { type: 'hello.denied', reason: 'invalid token', ...reqId });
        client.socket.close(4003, 'invalid token');
        return;
      }
      client.authed = true;
      broker.clientsChanged([...clients].filter((c) => c.authed).length, 0);
      send(client, {
        type: 'hello.ok',
        serverVersion: SERVER_VERSION,
        protocolVersion: PROTOCOL_VERSION,
        ...reqId,
      });
      return;
    }
    if (!client.authed) {
      send(client, {
        type: 'error',
        code: 'unauthenticated',
        message: 'send hello first',
        ...reqId,
      });
      client.socket.close(4003, 'unauthenticated');
      return;
    }

    switch (msg.type) {
      case 'agents.list':
        send(client, { type: 'agents', agents: registry.list(), ...reqId });
        return;
      case 'session.create': {
        const meta = await sessions.create({
          agentId: msg.agentId,
          cwd: msg.cwd,
          ...(msg.mode ? { mode: msg.mode } : {}),
          ...(msg.model ? { model: msg.model } : {}),
        });
        client.subscriptions.add(meta.sessionId);
        send(client, {
          type: 'session.created',
          sessionId: meta.sessionId,
          agentId: meta.agentId,
          ...reqId,
        });
        return;
      }
      case 'session.list':
        send(client, { type: 'sessions', sessions: await sessions.list(), ...reqId });
        return;
      case 'session.open': {
        // Subscribe in the same tick the snapshot is taken so no event is lost or duplicated.
        const { meta, items } = await sessions.open(msg.sessionId);
        client.subscriptions.add(meta.sessionId);
        send(client, {
          type: 'session.history',
          sessionId: meta.sessionId,
          agentId: meta.agentId,
          items,
          ...reqId,
        });
        return;
      }
      case 'session.close':
        client.subscriptions.delete(msg.sessionId);
        if (![...clients].some((c) => c.subscriptions.has(msg.sessionId)))
          await sessions.close(msg.sessionId);
        return;
      case 'prompt.send':
        await sessions.send(msg.sessionId, {
          text: msg.text,
          ...(msg.attachments ? { attachments: msg.attachments } : {}),
        });
        return;
      case 'prompt.cancel':
        await sessions.cancel(msg.sessionId);
        return;
      case 'permission.respond':
        broker.respond(msg.requestId, msg.optionId);
        return;
      case 'session.switchAgent':
        await sessions.switchAgent(msg.sessionId, msg.toAgentId, msg.strategy);
        return;
      default:
        throw new BenjamimError(
          'unknown_message',
          `unexpected message ${(msg as { type: string }).type}`,
        );
    }
  }

  if (options.uiDir) serveStatic(app, options.uiDir);

  await app.listen({ host: config.server.host, port: options.port ?? config.server.port });
  const address = app.server.address();
  port = typeof address === 'object' && address ? address.port : 0;
  const host = config.server.host === '::1' ? '[::1]' : config.server.host;
  const url = `http://${host}:${port}`;
  logger.info({ url, agents: registry.list().map((a) => a.id) }, 'gateway listening');

  let closing: Promise<void> | null = null;
  return {
    url,
    port,
    token,
    registry,
    sessions,
    close: () => {
      closing ??= (async () => {
        broker.cancelAll();
        await sessions.cancelAll();
        for (const client of clients) client.socket.close(1001, 'server shutting down');
        await registry.stopAll();
        await history.flush();
        await app.close();
        logger.info('gateway stopped');
      })();
      return closing;
    },
  };
}

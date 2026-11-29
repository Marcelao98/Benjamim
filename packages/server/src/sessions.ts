import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import type { AcpAdapter } from '@benjamim/adapter-acp';
import {
  type AgentEvent,
  type HistoryItem,
  type PromptInput,
  reduceHistory,
  type SessionSummary,
  type SwitchStrategy,
} from '@benjamim/core';
import { BenjamimError, errorCode, errorMessage } from './errors.js';
import type { HistoryStore, SessionMeta } from './history.js';
import type { Logger } from './logger.js';
import type { PermissionBroker } from './permissions.js';
import type { AgentRegistry } from './registry.js';
import { contextPrompt, SUMMARY_PROMPT, transcript } from './switch.js';

interface QueuedPrompt {
  input: PromptInput;
}

interface Session {
  meta: SessionMeta;
  items: HistoryItem[];
  queue: QueuedPrompt[];
  running: boolean;
  switching: boolean;
  /** Registry generation the `agentSessionId` belongs to; null = must load or recreate. */
  generation: number | null;
  /** Agent-side session id of the running turn, for cancel. */
  turnAgentSessionId: string | null;
}

export interface SessionManagerOptions {
  registry: AgentRegistry;
  history: HistoryStore;
  broker: PermissionBroker;
  logger: Logger;
  allowedRoots?: string[] | undefined;
  turnTimeoutMs?: number | undefined;
  onItem: (sessionId: string, item: HistoryItem) => void;
}

export class SessionManager {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly options: SessionManagerOptions) {}

  async create(opts: {
    agentId: string;
    cwd: string;
    mode?: string;
    model?: string;
  }): Promise<SessionMeta> {
    const cwd = await this.validateCwd(opts.cwd);
    const { adapter, generation } = await this.options.registry.get(opts.agentId);
    const created = await adapter.newSession({
      cwd,
      ...(opts.mode ? { mode: opts.mode } : {}),
      ...(opts.model ? { model: opts.model } : {}),
    });
    const now = Date.now();
    const meta: SessionMeta = {
      sessionId: randomUUID(),
      agentId: opts.agentId,
      cwd,
      title: 'New session',
      createdAt: now,
      updatedAt: now,
      agentSessionId: created.sessionId,
    };
    await this.options.history.writeMeta(meta);
    this.sessions.set(meta.sessionId, {
      meta,
      items: [],
      queue: [],
      running: false,
      switching: false,
      generation,
      turnAgentSessionId: null,
    });
    this.log(meta.sessionId).info({ agentId: meta.agentId, cwd }, 'session created');
    return meta;
  }

  list(): Promise<SessionSummary[]> {
    return this.options.history.list();
  }

  /** Returns the full transcript; loads (and repairs) it from disk after a restart. */
  async open(sessionId: string): Promise<{ meta: SessionMeta; items: HistoryItem[] }> {
    const session = await this.load(sessionId);
    return { meta: session.meta, items: session.items.slice() };
  }

  /** Forgets in-memory state; the transcript stays on disk. */
  async close(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.queue.length = 0;
    if (session.running) await this.cancel(sessionId);
    this.sessions.delete(sessionId);
  }

  async send(sessionId: string, input: PromptInput): Promise<void> {
    const session = await this.load(sessionId);
    if (session.switching) throw new BenjamimError('session_busy', 'agent switch in progress');
    if (session.items.every((i) => i.kind !== 'user')) {
      session.meta.title = input.text.replace(/\s+/g, ' ').trim().slice(0, 60) || 'New session';
    }
    this.record(session, { kind: 'user', id: randomUUID(), text: input.text, at: Date.now() });
    session.queue.push({ input });
    void this.drain(session);
  }

  async cancel(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session?.running || !session.turnAgentSessionId) return;
    const { adapter } = await this.options.registry.get(session.meta.agentId);
    await adapter.cancel(session.turnAgentSessionId);
  }

  async switchAgent(sessionId: string, toAgentId: string, strategy: SwitchStrategy): Promise<void> {
    const session = await this.load(sessionId);
    const from = session.meta.agentId;
    if (session.running || session.queue.length > 0 || session.switching) {
      throw new BenjamimError(
        'session_busy',
        'wait for the current turn to finish before switching',
      );
    }
    if (toAgentId === from) throw new BenjamimError('same_agent', `session already uses "${from}"`);
    if (!this.options.registry.has(toAgentId)) {
      throw new BenjamimError('unknown_agent', `agent "${toAgentId}" is not configured`);
    }
    session.switching = true;
    try {
      let body = '';
      if (strategy === 'replay')
        body = transcript(session.items, from, (id) => this.options.registry.label(id));
      if (strategy === 'summary') body = await this.summarize(session);

      const { adapter, generation } = await this.options.registry.get(toAgentId);
      const created = await adapter.newSession({ cwd: session.meta.cwd });
      session.meta.agentId = toAgentId;
      session.meta.agentSessionId = created.sessionId;
      session.generation = generation;
      await this.options.history.writeMeta(session.meta);
      // Queue the context before announcing the switch, so any prompt sent after the
      // marker reaches the new agent after its context.
      if (strategy !== 'fresh') {
        session.queue.push({
          input: { text: contextPrompt(strategy, this.options.registry.label(from), body) },
        });
      }
      session.switching = false;
      this.record(session, {
        kind: 'agent_switched',
        from,
        to: toAgentId,
        strategy,
        at: Date.now(),
      });
      this.log(sessionId).info({ from, to: toAgentId, strategy }, 'agent switched');
    } finally {
      session.switching = false;
    }
    void this.drain(session);
  }

  /** Called by the permission broker so answers and expiries land in the transcript. */
  async recordPermission(sessionId: string, requestId: string, optionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session)
      this.record(session, { kind: 'permission_resolved', requestId, optionId, at: Date.now() });
  }

  /** Cancels running turns (used on shutdown). */
  async cancelAll(): Promise<void> {
    await Promise.all(
      [...this.sessions.keys()].map((id) => this.cancel(id).catch(() => undefined)),
    );
  }

  // ---- internals ----

  private log(sessionId: string): Logger {
    return this.options.logger.child({ sessionId });
  }

  private async load(sessionId: string): Promise<Session> {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;
    const meta = await this.options.history.readMeta(sessionId).catch(() => null);
    if (!meta) throw new BenjamimError('unknown_session', `session ${sessionId} does not exist`);
    const session: Session = {
      meta,
      items: await this.options.history.read(sessionId),
      queue: [],
      running: false,
      switching: false,
      generation: null,
      turnAgentSessionId: null,
    };
    this.sessions.set(sessionId, session);
    // A turn that was running when the server stopped will never finish: close it.
    if (reduceHistory(sessionId, meta.agentId, session.items).busy) {
      this.record(
        session,
        this.event(session, {
          code: 'interrupted',
          message: 'the server stopped during this turn',
        }),
      );
      this.record(session, {
        kind: 'event',
        event: { type: 'turn_end', sessionId, stopReason: 'cancelled' },
        at: Date.now(),
      });
    }
    return session;
  }

  private event(session: Session, error: { code: string; message: string }): HistoryItem {
    return {
      kind: 'event',
      event: {
        type: 'error',
        sessionId: session.meta.sessionId,
        agentId: session.meta.agentId,
        ...error,
      },
      at: Date.now(),
    };
  }

  private record(session: Session, item: HistoryItem): void {
    session.items.push(item);
    session.meta.updatedAt = item.at;
    this.options.history.append(session.meta.sessionId, item);
    this.options.onItem(session.meta.sessionId, item);
  }

  private async validateCwd(cwd: string): Promise<string> {
    if (!isAbsolute(cwd)) throw new BenjamimError('invalid_cwd', 'cwd must be an absolute path');
    let real: string;
    try {
      real = await realpath(cwd);
      if (!(await stat(real)).isDirectory()) throw new Error('not a directory');
    } catch {
      throw new BenjamimError('invalid_cwd', `cwd ${cwd} is not an existing directory`);
    }
    const roots = this.options.allowedRoots;
    if (roots?.length) {
      const allowed = await Promise.all(
        roots.map(async (root) => {
          const realRoot = await realpath(root).catch(() => null);
          if (!realRoot) return false;
          const rel = relative(realRoot, real);
          return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
        }),
      );
      if (!allowed.some(Boolean)) {
        throw new BenjamimError('cwd_not_allowed', `cwd ${cwd} is outside allowedRoots`);
      }
    }
    return real;
  }

  /** Makes sure the agent process runs and knows this session; returns the agent-side id. */
  private async ensureAgentSession(
    session: Session,
  ): Promise<{ adapter: AcpAdapter; agentSessionId: string }> {
    const { meta } = session;
    const { adapter, generation } = await this.options.registry.get(meta.agentId);
    if (meta.agentSessionId && session.generation === generation) {
      return { adapter, agentSessionId: meta.agentSessionId };
    }
    if (meta.agentSessionId && adapter.capabilities?.loadSession) {
      try {
        await adapter.loadSession({ sessionId: meta.agentSessionId, cwd: meta.cwd });
        session.generation = generation;
        return { adapter, agentSessionId: meta.agentSessionId };
      } catch (err) {
        this.log(meta.sessionId).warn({ err }, 'session/load failed; creating a new agent session');
      }
    }
    const hadSession = meta.agentSessionId !== null;
    const created = await adapter.newSession({ cwd: meta.cwd });
    meta.agentSessionId = created.sessionId;
    session.generation = generation;
    await this.options.history.writeMeta(meta);
    if (hadSession) {
      this.record(
        session,
        this.event(session, {
          code: 'context_reset',
          message:
            'the agent restarted and could not restore its session; it no longer remembers earlier turns',
        }),
      );
    }
    return { adapter, agentSessionId: created.sessionId };
  }

  private async drain(session: Session): Promise<void> {
    if (session.running) return;
    session.running = true;
    try {
      let next = session.queue.shift();
      while (next) {
        await this.runTurn(session, next.input);
        next = session.queue.shift();
      }
    } finally {
      session.running = false;
      await this.options.history.writeMeta(session.meta).catch(() => undefined);
    }
  }

  private async runTurn(session: Session, input: PromptInput): Promise<void> {
    const sessionId = session.meta.sessionId;
    const log = this.log(sessionId);
    let ended = false;
    let timer: NodeJS.Timeout | undefined;
    try {
      const { adapter, agentSessionId } = await this.ensureAgentSession(session);
      session.turnAgentSessionId = agentSessionId;
      if (this.options.turnTimeoutMs) {
        timer = setTimeout(() => {
          log.warn({ timeoutMs: this.options.turnTimeoutMs }, 'turn timed out; cancelling');
          this.record(
            session,
            this.event(session, { code: 'turn_timeout', message: 'the turn took too long' }),
          );
          void adapter.cancel(agentSessionId);
        }, this.options.turnTimeoutMs);
      }
      for await (const raw of adapter.prompt(agentSessionId, input)) {
        const event = { ...raw, sessionId } as AgentEvent;
        if (event.type === 'permission_request') {
          log.info({ requestId: event.requestId, title: event.title }, 'permission requested');
          this.options.broker.add({
            requestId: event.requestId,
            sessionId,
            options: event.options,
            respond: (optionId) => adapter.respondPermission(event.requestId, optionId),
          });
        }
        if (event.type === 'turn_end') ended = true;
        this.record(session, { kind: 'event', event, at: Date.now() });
      }
    } catch (err) {
      log.error({ err }, 'turn failed');
      this.record(
        session,
        this.event(session, { code: errorCode(err), message: errorMessage(err) }),
      );
    } finally {
      clearTimeout(timer);
      session.turnAgentSessionId = null;
      this.options.broker.dropSession(sessionId);
      if (!ended) {
        this.record(session, {
          kind: 'event',
          event: { type: 'turn_end', sessionId, stopReason: 'refusal' },
          at: Date.now(),
        });
      }
    }
  }

  /** Asks the current agent for a summary without showing that turn in the transcript. */
  private async summarize(session: Session): Promise<string> {
    const { adapter, agentSessionId } = await this.ensureAgentSession(session);
    let text = '';
    for await (const event of adapter.prompt(agentSessionId, { text: SUMMARY_PROMPT })) {
      if (event.type === 'message_delta') text += event.text;
      if (event.type === 'permission_request')
        adapter.respondPermission(event.requestId, 'cancelled');
      if (event.type === 'error') throw new BenjamimError('summary_failed', event.message);
    }
    return text.trim();
  }
}

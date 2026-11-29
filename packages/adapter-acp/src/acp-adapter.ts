import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentConfig,
  AgentEvent,
  AgentState,
  PromptInput,
} from '@benjamim/core';
import { AsyncQueue } from './queue.js';
import {
  findConfigOption,
  MessageIds,
  sessionLists,
  toCapabilities,
  toolUpdateEvents,
  translateUpdate,
} from './translate.js';

export interface AcpAdapterOptions {
  config: AgentConfig;
  /** Full environment for the child. Defaults to `process.env` + `config.env`. */
  env?: Record<string, string | undefined>;
  /** Working directory for the process. Defaults to `config.cwd` or `process.cwd()`. */
  cwd?: string;
  /** `npx -y` cold starts take ~30 s, so this is generous. */
  initializeTimeoutMs?: number;
  /** Grace period between SIGTERM and SIGKILL on `stop()`. */
  killTimeoutMs?: number;
  onStatus?: (state: AgentState) => void;
  onStderr?: (line: string) => void;
  onExit?: (info: {
    code: number | null;
    signal: NodeJS.Signals | null;
    expected: boolean;
  }) => void;
  clientInfo?: { name: string; version: string };
}

export class AdapterError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'AdapterError';
  }
}

interface Turn {
  sessionId: string;
  queue: AsyncQueue<AgentEvent>;
  ids: MessageIds;
  cancelled: boolean;
  ended: boolean;
}

interface PendingPermission {
  sessionId: string;
  resolve: (response: acp.RequestPermissionResponse) => void;
}

export class AcpAdapter implements AgentAdapter {
  readonly id: string;
  private readonly options: AcpAdapterOptions;
  private child: ChildProcess | null = null;
  private connection: acp.ClientConnection | null = null;
  private caps: AgentCapabilities | null = null;
  private info: { name: string; version: string } | null = null;
  private state: AgentState = 'stopped';
  private stopping = false;
  private exited: Promise<void> = Promise.resolve();
  private readonly turns = new Map<string, Turn>();
  private readonly permissions = new Map<string, PendingPermission>();
  private readonly configOptions = new Map<string, acp.SessionConfigOption[]>();

  constructor(options: AcpAdapterOptions) {
    this.options = options;
    this.id = options.config.id;
  }

  /** Capabilities from `initialize`, enriched with modes/models after the first session. */
  get capabilities(): AgentCapabilities | null {
    return this.caps;
  }

  /** `agentInfo` from `initialize` (adapter-specific, for diagnostics). */
  get agentInfo(): { name: string; version: string } | null {
    return this.info;
  }

  get status(): AgentState {
    return this.state;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  async start(): Promise<AgentCapabilities> {
    if (this.connection) throw new AdapterError('already_started', `agent "${this.id}" is running`);
    const { config } = this.options;
    this.stopping = false;
    this.setState('starting');

    const child = spawn(config.command, config.args ?? [], {
      cwd: this.options.cwd ?? config.cwd ?? process.cwd(),
      env: this.options.env ?? { ...process.env, ...config.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      // Own process group, so stop() can kill wrappers like `npx` and their children.
      detached: true,
    });
    this.child = child;

    const spawned = new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', (err) =>
        reject(
          new AdapterError('spawn_failed', `cannot start "${config.command}": ${err.message}`),
        ),
      );
    });
    this.exited = new Promise((resolve) => child.once('exit', () => resolve()));
    child.once('exit', (code, signal) => this.handleExit(code, signal));
    // Late errors (EPIPE after a crash) surface through 'exit'; never let them throw.
    child.on('error', () => undefined);
    child.stdin?.on('error', () => undefined);

    if (child.stderr) {
      createInterface({ input: child.stderr }).on('line', (line) => this.options.onStderr?.(line));
    }

    try {
      await spawned;
    } catch (err) {
      this.child = null;
      this.setState('crashed');
      throw err;
    }

    const stream = acp.ndJsonStream(
      Writable.toWeb(child.stdin as Writable) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout as Readable) as ReadableStream<Uint8Array>,
    );
    const app = acp
      .client({ name: 'benjamim' })
      .onNotification('session/update', ({ params }) => this.handleUpdate(params))
      .onRequest('session/request_permission', ({ params, signal }) =>
        this.handlePermission(params, signal),
      );
    this.connection = app.connect(stream);

    try {
      const init = await this.withTimeout<acp.InitializeResponse>(
        this.connection.agent.request('initialize', {
          protocolVersion: acp.PROTOCOL_VERSION,
          // ADR-009: no delegated fs/terminal; agents use their own tools.
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: this.options.clientInfo ?? { name: 'benjamim', version: '0.0.0' },
        }),
        this.options.initializeTimeoutMs ?? 120_000,
        'initialize_timeout',
      );
      this.caps = toCapabilities(init);
      if (init.agentInfo)
        this.info = { name: init.agentInfo.name, version: init.agentInfo.version };
      this.setState('ready');
      return this.caps;
    } catch (err) {
      await this.stop();
      this.setState('crashed');
      throw toAdapterError(err);
    }
  }

  async newSession(opts: {
    cwd: string;
    mode?: string;
    model?: string;
  }): Promise<{ sessionId: string }> {
    const agent = this.agent();
    const create = () => agent.request('session/new', { cwd: opts.cwd, mcpServers: [] });
    let session: acp.NewSessionResponse;
    try {
      session = await create();
    } catch (err) {
      session = await this.retryAfterAuth(err, create);
    }
    this.rememberSession(session.sessionId, session);
    if (opts.mode) await this.setMode(session.sessionId, opts.mode);
    if (opts.model) await this.setModel(session.sessionId, opts.model);
    return { sessionId: session.sessionId };
  }

  async loadSession(opts: { sessionId: string; cwd: string }): Promise<void> {
    if (!this.caps?.loadSession) {
      throw new AdapterError('unsupported', `agent "${this.id}" cannot load sessions`);
    }
    try {
      const loaded = await this.agent().request('session/load', {
        sessionId: opts.sessionId,
        cwd: opts.cwd,
        mcpServers: [],
      });
      this.rememberSession(opts.sessionId, loaded ?? {});
    } catch (err) {
      throw toAdapterError(err);
    }
  }

  prompt(sessionId: string, input: PromptInput): AsyncIterable<AgentEvent> {
    const agent = this.agent();
    const connection = this.connection as acp.ClientConnection;
    if (this.turns.has(sessionId)) {
      throw new AdapterError('turn_in_progress', `session ${sessionId} already has a running turn`);
    }
    const turn: Turn = {
      sessionId,
      queue: new AsyncQueue(),
      ids: new MessageIds(randomUUID()),
      cancelled: false,
      ended: false,
    };
    this.turns.set(sessionId, turn);
    this.setState('busy');

    const prompt: acp.ContentBlock[] = [{ type: 'text', text: input.text }];
    for (const a of input.attachments ?? []) {
      if (a.mime.startsWith('image/'))
        prompt.push({ type: 'image', mimeType: a.mime, data: a.dataBase64 });
    }

    agent.request('session/prompt', { sessionId, prompt }).then(
      (response) => this.endTurn(turn, response.stopReason),
      (err: unknown) => {
        // A closed connection means the process went away, whatever error the SDK reports.
        const crashed =
          connection.signal.aborted && !(err instanceof acp.RequestError) && !this.stopping;
        const error = crashed
          ? new AdapterError('agent_crashed', `agent "${this.id}" exited during the turn`)
          : toAdapterError(err);
        turn.queue.push({
          type: 'error',
          sessionId,
          agentId: this.id,
          code: error.code,
          message: error.message,
        });
        this.endTurn(turn, turn.cancelled ? 'cancelled' : 'refusal');
      },
    );

    const adapter = this;
    return {
      async *[Symbol.asyncIterator]() {
        try {
          for await (const event of turn.queue) {
            yield event;
            if (event.type === 'turn_end') return;
          }
        } finally {
          // Consumer stopped early: cancel the agent's turn so it does not run unattended.
          if (!turn.ended) await adapter.cancel(sessionId).catch(() => undefined);
        }
      },
    };
  }

  async cancel(sessionId: string): Promise<void> {
    const turn = this.turns.get(sessionId);
    if (turn) turn.cancelled = true;
    this.cancelPermissions(sessionId);
    if (!this.connection) return;
    await this.connection.agent.notify('session/cancel', { sessionId });
  }

  respondPermission(requestId: string, optionId: string | 'cancelled'): void {
    const pending = this.permissions.get(requestId);
    if (!pending) return;
    this.permissions.delete(requestId);
    pending.resolve(
      optionId === 'cancelled'
        ? { outcome: { outcome: 'cancelled' } }
        : { outcome: { outcome: 'selected', optionId } },
    );
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    const option = findConfigOption(this.configOptions.get(sessionId), 'mode');
    try {
      if (option) {
        await this.setConfigOption(sessionId, option.id, modeId);
      } else {
        await this.agent().request('session/set_mode', { sessionId, modeId });
      }
    } catch (err) {
      throw toAdapterError(err);
    }
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    const option = findConfigOption(this.configOptions.get(sessionId), 'model');
    if (!option) throw new AdapterError('unsupported', `agent "${this.id}" has no model option`);
    try {
      await this.setConfigOption(sessionId, option.id, modelId);
    } catch (err) {
      throw toAdapterError(err);
    }
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.stopping = true;
    for (const sessionId of this.turns.keys()) this.cancelPermissions(sessionId);
    this.connection?.close();
    this.connection = null;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.stdin?.end();
      killGroup(child, 'SIGTERM');
      const timer = setTimeout(
        () => killGroup(child, 'SIGKILL'),
        this.options.killTimeoutMs ?? 3000,
      );
      await this.exited;
      clearTimeout(timer);
    }
    this.child = null;
    this.setState('stopped');
  }

  // ---- internals ----

  private agent(): acp.ClientContext {
    if (!this.connection)
      throw new AdapterError('not_started', `agent "${this.id}" is not running`);
    return this.connection.agent;
  }

  private setState(state: AgentState): void {
    if (this.state === state) return;
    this.state = state;
    this.options.onStatus?.(state);
  }

  private rememberSession(
    sessionId: string,
    session: {
      modes?: acp.SessionModeState | null;
      configOptions?: acp.SessionConfigOption[] | null;
    },
  ): void {
    if (session.configOptions) this.configOptions.set(sessionId, session.configOptions);
    if (this.caps) this.caps = { ...this.caps, ...sessionLists(session) };
  }

  private async setConfigOption(sessionId: string, configId: string, value: string): Promise<void> {
    const res = await this.agent().request('session/set_config_option', {
      sessionId,
      configId,
      value,
    });
    this.configOptions.set(sessionId, res.configOptions);
  }

  private async retryAfterAuth<T>(err: unknown, retry: () => Promise<T>): Promise<T> {
    const methods = this.caps?.authMethods ?? [];
    const authRequired = err instanceof acp.RequestError && err.code === -32000;
    const method = methods[0];
    if (!authRequired || !method) throw toAdapterError(err);
    try {
      await this.agent().request('authenticate', { methodId: method.id });
      return await retry();
    } catch {
      throw new AdapterError(
        'auth_required',
        `agent "${this.id}" needs login (${methods.map((m) => m.label).join(', ')}); run its login command in a terminal`,
      );
    }
  }

  private handleUpdate(notification: acp.SessionNotification): void {
    const turn = this.turns.get(notification.sessionId);
    if (!turn || turn.ended) return; // updates outside a turn (e.g. load replay) are not ours
    for (const event of translateUpdate(notification.sessionId, notification.update, turn.ids)) {
      turn.queue.push(event);
    }
  }

  private handlePermission(
    params: acp.RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<acp.RequestPermissionResponse> {
    const turn = this.turns.get(params.sessionId);
    if (!turn || turn.ended || turn.cancelled) {
      return Promise.resolve({ outcome: { outcome: 'cancelled' } });
    }
    const requestId = randomUUID();
    return new Promise((resolve) => {
      this.permissions.set(requestId, { sessionId: params.sessionId, resolve });
      signal.addEventListener('abort', () => this.respondPermission(requestId, 'cancelled'), {
        once: true,
      });
      turn.ids.breakSegment();
      // The request's toolCall often carries what is about to happen (e.g. the diff of an
      // edit): surface it on the tool card first so the user sees it before deciding.
      if (params.toolCall.toolCallId) {
        for (const e of toolUpdateEvents(
          params.sessionId,
          { ...params.toolCall, status: null },
          turn.ids,
        )) {
          turn.queue.push(e);
        }
      }
      const event: Extract<AgentEvent, { type: 'permission_request' }> = {
        type: 'permission_request',
        sessionId: params.sessionId,
        requestId,
        title: params.toolCall.title ?? 'Permission requested',
        options: params.options.map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind })),
      };
      if (params.toolCall.toolCallId) event.toolCallId = params.toolCall.toolCallId;
      turn.queue.push(event);
    });
  }

  private cancelPermissions(sessionId: string): void {
    for (const [requestId, pending] of this.permissions) {
      if (pending.sessionId === sessionId) this.respondPermission(requestId, 'cancelled');
    }
  }

  private endTurn(turn: Turn, stopReason: acp.StopReason): void {
    if (turn.ended) return;
    turn.ended = true;
    this.cancelPermissions(turn.sessionId);
    turn.queue.push({ type: 'turn_end', sessionId: turn.sessionId, stopReason });
    turn.queue.close();
    this.turns.delete(turn.sessionId);
    if (this.turns.size === 0 && this.state === 'busy') this.setState('ready');
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    const expected = this.stopping;
    this.child = null;
    const connection = this.connection;
    this.connection = null;
    // Rejects in-flight requests, which ends every open turn with error + turn_end.
    connection?.close(
      new AdapterError(
        'agent_crashed',
        `agent "${this.id}" exited (code ${code}, signal ${signal})`,
      ),
    );
    this.setState(expected ? 'stopped' : 'crashed');
    this.options.onExit?.({ code, signal, expected });
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number, code: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new AdapterError(code, `agent "${this.id}" did not answer within ${ms} ms`)),
        ms,
      );
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

export function toAdapterError(err: unknown, fallbackCode?: string): AdapterError {
  if (err instanceof AdapterError) return err;
  if (err instanceof acp.RequestError) {
    const data = err.data as { message?: unknown } | undefined;
    const detail = typeof data?.message === 'string' ? data.message : err.message;
    return new AdapterError(fallbackCode ?? `acp_${err.code}`, detail);
  }
  const message = err instanceof Error ? err.message : String(err);
  return new AdapterError(fallbackCode ?? 'adapter_error', message);
}

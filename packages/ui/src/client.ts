import {
  type ClientMessage,
  PROTOCOL_VERSION,
  parseServerMessage,
  type ServerMessage,
} from '@benjamim/core';

export type ConnectionState = 'connecting' | 'open' | 'closed' | 'denied';

export interface BenjamimClientOptions {
  /** Gateway base URL, e.g. `http://127.0.0.1:7777`. */
  serverUrl: string;
  token: string;
  clientVersion?: string;
  /** Reconnect delays in ms; the last one repeats. */
  backoffMs?: number[];
  /** Injectable for tests. */
  WebSocket?: typeof WebSocket;
}

type Body<T> = T extends unknown ? Omit<T, 'reqId'> : never;
export type ClientRequest = Body<ClientMessage>;

/** Reply types that answer a request directly (matched by `reqId`). */
const REPLIES = new Set<ServerMessage['type']>([
  'agents',
  'session.created',
  'sessions',
  'session.history',
]);

export function toWebSocketUrl(serverUrl: string): string {
  const url = new URL(serverUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/$/, '')}/ws`;
  url.hash = '';
  url.search = '';
  return url.toString();
}

/**
 * WebSocket wrapper for the Benjamim protocol: hello handshake, zod-validated
 * messages, request/reply correlation and automatic reconnection.
 */
export class BenjamimClient {
  private socket: WebSocket | null = null;
  private state: ConnectionState = 'closed';
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private seq = 0;
  private readonly messageListeners = new Set<(m: ServerMessage) => void>();
  private readonly stateListeners = new Set<(s: ConnectionState, reason?: string) => void>();
  private readonly pending = new Map<
    string,
    { resolve: (m: ServerMessage) => void; reject: (e: Error) => void }
  >();
  private readonly options: BenjamimClientOptions;

  constructor(options: BenjamimClientOptions) {
    this.options = options;
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  connect(): void {
    this.stopped = false;
    if (this.socket) return;
    this.setState('connecting');
    const WS = this.options.WebSocket ?? WebSocket;
    const socket = new WS(toWebSocketUrl(this.options.serverUrl));
    this.socket = socket;
    socket.onopen = () => {
      socket.send(
        JSON.stringify({
          type: 'hello',
          token: this.options.token,
          clientVersion: this.options.clientVersion ?? '0.1.0',
          protocolVersion: PROTOCOL_VERSION,
        } satisfies ClientMessage),
      );
    };
    socket.onmessage = (e) => this.receive(String(e.data));
    socket.onclose = () => {
      this.socket = null;
      for (const p of this.pending.values()) p.reject(new Error('connection closed'));
      this.pending.clear();
      if (this.state === 'denied' || this.stopped) {
        if (this.state !== 'denied') this.setState('closed');
        return;
      }
      this.setState('closed');
      this.scheduleReconnect();
    };
  }

  close(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.socket?.close();
  }

  onMessage(listener: (m: ServerMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onState(listener: (s: ConnectionState, reason?: string) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /** Fire-and-forget message (errors still arrive as `error` messages). */
  send(message: ClientRequest): void {
    if (this.state !== 'open' || !this.socket) throw new Error('not connected');
    this.socket.send(JSON.stringify(message));
  }

  /** Sends a message and resolves with its direct reply (or rejects with its error). */
  request(message: ClientRequest): Promise<ServerMessage> {
    const reqId = `r${++this.seq}`;
    return new Promise((resolve, reject) => {
      if (this.state !== 'open' || !this.socket) {
        reject(new Error('not connected'));
        return;
      }
      this.pending.set(reqId, { resolve, reject });
      this.socket.send(JSON.stringify({ ...message, reqId }));
    });
  }

  private receive(raw: string): void {
    const parsed = parseServerMessage(raw);
    if (!parsed.ok) {
      console.warn(`[benjamim] ignoring invalid server message: ${parsed.message}`);
      return;
    }
    const message = parsed.value;
    if (message.type === 'hello.ok') {
      this.attempt = 0;
      this.setState('open');
    } else if (message.type === 'hello.denied') {
      this.setState('denied', message.reason);
    }
    for (const listener of this.messageListeners) listener(message);
    if (message.reqId) {
      const pending = this.pending.get(message.reqId);
      if (pending && (REPLIES.has(message.type) || message.type === 'error')) {
        this.pending.delete(message.reqId);
        if (message.type === 'error')
          pending.reject(Object.assign(new Error(message.message), { code: message.code }));
        else pending.resolve(message);
      }
    }
  }

  private scheduleReconnect(): void {
    const backoff = this.options.backoffMs ?? [250, 500, 1000, 2000, 5000];
    const delay = backoff[Math.min(this.attempt, backoff.length - 1)] ?? 1000;
    this.attempt += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  private setState(state: ConnectionState, reason?: string): void {
    if (this.state === state) return;
    this.state = state;
    for (const listener of this.stateListeners) listener(state, reason);
  }
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { BenjamimClient, type ConnectionState, toWebSocketUrl } from '../src/index.js';

class FakeSocket {
  static instances: FakeSocket[] = [];
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.onclose?.();
  }
  open() {
    this.onopen?.();
  }
  reply(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

function makeClient() {
  FakeSocket.instances = [];
  const states: ConnectionState[] = [];
  const client = new BenjamimClient({
    serverUrl: 'http://127.0.0.1:7777',
    token: 'tok',
    backoffMs: [10],
    WebSocket: FakeSocket as unknown as typeof WebSocket,
  });
  client.onState((s) => states.push(s));
  client.connect();
  const socket = () => FakeSocket.instances.at(-1) as FakeSocket;
  const ready = () => {
    socket().open();
    socket().reply({ type: 'hello.ok', serverVersion: '0', protocolVersion: 1 });
  };
  return { client, states, socket, ready };
}

afterEach(() => vi.useRealTimers());

describe('BenjamimClient', () => {
  it('builds the WebSocket URL from the server URL', () => {
    expect(toWebSocketUrl('http://127.0.0.1:7777')).toBe('ws://127.0.0.1:7777/ws');
    expect(toWebSocketUrl('https://host/base/#token=x')).toBe('wss://host/base/ws');
  });

  it('says hello on open and becomes open on hello.ok', () => {
    const { socket, ready, states } = makeClient();
    ready();
    expect(socket().sent[0]).toMatchObject({ type: 'hello', token: 'tok', protocolVersion: 1 });
    expect(states).toEqual(['connecting', 'open']);
  });

  it('correlates replies and errors by reqId', async () => {
    const { client, socket, ready } = makeClient();
    ready();
    const agents = client.request({ type: 'agents.list' });
    const bad = client.request({ type: 'session.open', sessionId: 'x' });
    const [, a, b] = socket().sent as { reqId: string }[];
    socket().reply({ type: 'error', code: 'unknown_session', message: 'nope', reqId: b?.reqId });
    socket().reply({ type: 'agents', agents: [], reqId: a?.reqId });
    await expect(agents).resolves.toMatchObject({ type: 'agents' });
    await expect(bad).rejects.toMatchObject({ code: 'unknown_session' });
  });

  it('ignores invalid server messages', () => {
    const { client, socket, ready } = makeClient();
    const seen = vi.fn();
    client.onMessage(seen);
    ready();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    socket().reply({ type: 'bogus' });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('reconnects after the socket drops and rejects pending requests', async () => {
    vi.useFakeTimers();
    const { client, socket, ready, states } = makeClient();
    ready();
    const pending = client.request({ type: 'agents.list' });
    socket().close();
    await expect(pending).rejects.toThrow('connection closed');
    vi.advanceTimersByTime(20);
    expect(FakeSocket.instances).toHaveLength(2);
    ready();
    expect(states).toEqual(['connecting', 'open', 'closed', 'connecting', 'open']);
  });

  it('does not reconnect after hello.denied or close()', () => {
    vi.useFakeTimers();
    const { client, socket, states } = makeClient();
    socket().open();
    socket().reply({ type: 'hello.denied', reason: 'invalid token' });
    socket().close();
    vi.advanceTimersByTime(100);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(states.at(-1)).toBe('denied');
    client.close();
    expect(() => client.send({ type: 'agents.list' })).toThrow('not connected');
  });
});

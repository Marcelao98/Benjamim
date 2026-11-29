import { request } from 'node:http';
import { PROTOCOL_VERSION } from '@benjamim/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { connect, startGateway } from './helpers.js';

let gateway: Awaited<ReturnType<typeof startGateway>>;
beforeAll(async () => {
  gateway = await startGateway({ helloTimeoutMs: 300 });
});
afterAll(() => gateway.cleanup());

function get(path: string, host: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port: gateway.port, path, headers: { host } },
      (res) => {
        let body = '';
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('transport', () => {
  it('listens on loopback only', () => {
    expect(gateway.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('serves /healthz', async () => {
    const res = await get('/healthz', `127.0.0.1:${gateway.port}`);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({
      ok: true,
      protocolVersion: PROTOCOL_VERSION,
      agents: [
        { id: 'fake', status: 'stopped' },
        { id: 'fake2', status: 'stopped' },
        { id: 'broken', status: 'stopped' },
      ],
    });
  });

  it('rejects non-loopback Host headers (DNS rebinding)', async () => {
    const res = await get('/healthz', `evil.example:${gateway.port}`);
    expect(res.status).toBe(421);
  });

  it('rejects WebSocket upgrades from disallowed origins', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/ws`, {
      headers: { origin: 'https://evil.example' },
    });
    const status = await new Promise<number | undefined>((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
      ws.on('open', () => resolve(101));
    });
    expect(status).toBe(403);
  });

  it('accepts localhost origins on any port', async () => {
    const client = await connect(gateway, { origin: 'http://localhost:5173' });
    await client.close();
  });

  it('denies a wrong token and closes the socket', async () => {
    const client = await connect(gateway, { hello: false });
    client.send({
      type: 'hello',
      token: 'wrong',
      clientVersion: 't',
      protocolVersion: PROTOCOL_VERSION,
    });
    expect(await client.next('hello.denied')).toMatchObject({ reason: 'invalid token' });
    expect((await client.closed).code).toBe(4003);
  });

  it('denies a protocol version mismatch', async () => {
    const client = await connect(gateway, { hello: false });
    client.send({ type: 'hello', token: 'test-token', clientVersion: 't', protocolVersion: 999 });
    expect((await client.next('hello.denied')).reason).toContain('protocol 999');
  });

  it('refuses requests before hello', async () => {
    const client = await connect(gateway, { hello: false });
    client.send({ type: 'agents.list' });
    expect(await client.next('error')).toMatchObject({ code: 'unauthenticated' });
    expect((await client.closed).code).toBe(4003);
  });

  it('closes sockets that never say hello', async () => {
    const client = await connect(gateway, { hello: false });
    expect((await client.closed).code).toBe(4001);
  });

  it('rejects unknown and invalid messages clearly', async () => {
    const client = await connect(gateway);
    client.ws.send(JSON.stringify({ type: 'shell.exec', command: 'id' }));
    expect(await client.next('error')).toMatchObject({ code: 'unknown_message' });
    client.ws.send('not json');
    expect(await client.next('error')).toMatchObject({ code: 'bad_json' });
    client.ws.send(JSON.stringify({ type: 'session.open' }));
    expect(await client.next('error')).toMatchObject({ code: 'invalid_message' });
    await client.close();
  });

  it('rate limits floods', async () => {
    const client = await connect(gateway);
    for (let i = 0; i < 100; i += 1) client.ws.send('x');
    expect(await client.next('error', (m) => m.code === 'rate_limited')).toBeTruthy();
    await client.close();
  });

  it('lists enabled agents only', async () => {
    const client = await connect(gateway);
    client.send({ type: 'agents.list', reqId: 'r1' });
    const agents = await client.next('agents');
    expect(agents.reqId).toBe('r1');
    expect(agents.agents.map((a) => a.id)).toEqual(['fake', 'fake2', 'broken']);
    await client.close();
  });
});

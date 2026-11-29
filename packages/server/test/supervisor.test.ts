import { afterEach, describe, expect, it } from 'vitest';
import { connect, createSession, startGateway, untilTurnEnd } from './helpers.js';

const gateways: Awaited<ReturnType<typeof startGateway>>[] = [];
async function start(...args: Parameters<typeof startGateway>) {
  const gateway = await startGateway(...args);
  gateways.push(gateway);
  return gateway;
}
afterEach(async () => {
  await Promise.all(gateways.splice(0).map((g) => g.cleanup()));
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('supervisor', () => {
  it('reports a crash, restarts the agent and keeps the session usable', async () => {
    const gateway = await start();
    const client = await connect(gateway);
    const sessionId = await createSession(client);
    const pid = gateway.registry.pids().fake as number;
    client.send({ type: 'prompt.send', sessionId, text: 'crash' });
    const events = await untilTurnEnd(client, sessionId);
    expect(events.at(-2)).toMatchObject({ event: { type: 'error', code: 'agent_crashed' } });
    await client.next('event', (m) => m.event.type === 'status' && m.event.state === 'crashed');
    await client.next('event', (m) => m.event.type === 'status' && m.event.state === 'ready');
    expect(gateway.registry.pids().fake).not.toBe(pid);

    client.send({ type: 'prompt.send', sessionId, text: 'hello' });
    const after = await untilTurnEnd(client, sessionId);
    expect(after.at(-1)).toMatchObject({ event: { stopReason: 'end_turn' } });
    await client.close();
  });

  it('gives up after the restart limit', async () => {
    const gateway = await start({ restartBackoffMs: [] });
    const client = await connect(gateway);
    const sessionId = await createSession(client);
    client.send({ type: 'prompt.send', sessionId, text: 'crash' });
    await client.next('event', (m) => m.event.type === 'status' && m.event.state === 'crashed');
    await new Promise((r) => setTimeout(r, 200));
    expect(gateway.registry.list().find((a) => a.id === 'fake')?.status).toBe('crashed');
    expect(gateway.registry.pids().fake).toBeUndefined();
    await client.close();
  });

  it('leaves no agent processes behind on close', async () => {
    const gateway = await start();
    const client = await connect(gateway);
    await createSession(client, 'fake');
    await createSession(client, 'fake2');
    const pids = Object.values(gateway.registry.pids());
    expect(pids).toHaveLength(2);
    await gateway.close();
    expect(pids.filter(alive)).toEqual([]);
  });

  it('reports a clear error when an agent cannot start', async () => {
    const gateway = await start();
    const client = await connect(gateway);
    client.send({ type: 'session.create', agentId: 'broken', cwd: '/', reqId: 'b1' });
    expect(await client.next('error')).toMatchObject({ code: 'spawn_failed', reqId: 'b1' });
    // The status event was sent before the error reply; look in everything received.
    const states = client.received.flatMap((m) =>
      m.type === 'event' && m.event.type === 'status' && m.event.agentId === 'broken'
        ? [m.event.state]
        : [],
    );
    expect(states).toEqual(['starting', 'crashed']);
    await client.close();
  });
});

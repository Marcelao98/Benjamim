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

const lastText = (events: Awaited<ReturnType<typeof untilTurnEnd>>) =>
  events
    .flatMap((m) => (m.type === 'event' && m.event.type === 'message_delta' ? [m.event.text] : []))
    .at(-1);

describe('permissions', () => {
  it.each([
    ['yes', 'chose:yes'],
    ['no', 'chose:no'],
  ])('forwards the user choice %s to the agent', async (optionId, text) => {
    const gateway = await start();
    const client = await connect(gateway);
    const sessionId = await createSession(client);
    client.send({ type: 'prompt.send', sessionId, text: 'permission' });
    const request = await client.next('event', (m) => m.event.type === 'permission_request');
    if (request.event.type !== 'permission_request') throw new Error('unreachable');
    expect(request.event).toMatchObject({ sessionId, title: 'Run rm -rf build' });
    client.send({ type: 'permission.respond', requestId: request.event.requestId, optionId });
    const resolved = await client.next(
      'session.item',
      (m) => m.item.kind === 'permission_resolved',
    );
    expect(resolved.item).toMatchObject({ requestId: request.event.requestId, optionId });
    expect(lastText(await untilTurnEnd(client, sessionId))).toBe(text);
    await client.close();
  });

  it('rejects options the agent did not offer and unknown requests', async () => {
    const gateway = await start();
    const client = await connect(gateway);
    const sessionId = await createSession(client);
    client.send({ type: 'prompt.send', sessionId, text: 'permission' });
    const request = await client.next('event', (m) => m.event.type === 'permission_request');
    if (request.event.type !== 'permission_request') throw new Error('unreachable');
    client.send({
      type: 'permission.respond',
      requestId: request.event.requestId,
      optionId: 'allow_everything',
    });
    expect(await client.next('error')).toMatchObject({ code: 'invalid_option' });
    client.send({ type: 'permission.respond', requestId: 'nope', optionId: 'yes' });
    expect(await client.next('error')).toMatchObject({ code: 'unknown_request' });
    client.send({
      type: 'permission.respond',
      requestId: request.event.requestId,
      optionId: 'cancelled',
    });
    expect(lastText(await untilTurnEnd(client, sessionId))).toBe('chose:cancelled');
    await client.close();
  });

  it('expires unanswered requests as cancelled', async () => {
    const gateway = await start({ server: { permissionTimeoutMs: 200 } });
    const client = await connect(gateway);
    const sessionId = await createSession(client);
    client.send({ type: 'prompt.send', sessionId, text: 'permission' });
    await client.next('event', (m) => m.event.type === 'permission_request');
    const resolved = await client.next(
      'session.item',
      (m) => m.item.kind === 'permission_resolved',
    );
    expect(resolved.item).toMatchObject({ optionId: 'cancelled' });
    expect(lastText(await untilTurnEnd(client, sessionId))).toBe('chose:cancelled');
    await client.close();
  });

  it('cancels pending requests when the UI goes away', async () => {
    const gateway = await start({ permissionGraceMs: 100 });
    const a = await connect(gateway);
    const sessionId = await createSession(a);
    a.send({ type: 'prompt.send', sessionId, text: 'permission' });
    await a.next('event', (m) => m.event.type === 'permission_request');
    await a.close();
    await new Promise((r) => setTimeout(r, 400));
    const b = await connect(gateway);
    b.send({ type: 'session.open', sessionId });
    const history = await b.next('session.history');
    expect(
      history.items.some((i) => i.kind === 'permission_resolved' && i.optionId === 'cancelled'),
    ).toBe(true);
    await b.close();
  });

  it('keeps pending requests across a quick reconnect', async () => {
    const gateway = await start({ permissionGraceMs: 2000 });
    const a = await connect(gateway);
    const sessionId = await createSession(a);
    a.send({ type: 'prompt.send', sessionId, text: 'permission' });
    const request = await a.next('event', (m) => m.event.type === 'permission_request');
    if (request.event.type !== 'permission_request') throw new Error('unreachable');
    await a.close();
    const b = await connect(gateway);
    b.send({ type: 'session.open', sessionId });
    await b.next('session.history');
    b.send({ type: 'permission.respond', requestId: request.event.requestId, optionId: 'yes' });
    expect(lastText(await untilTurnEnd(b, sessionId))).toBe('chose:yes');
    await b.close();
  });
});

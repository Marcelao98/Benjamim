import { afterEach, describe, expect, it } from 'vitest';
import { connect, createSession, startGateway, untilTurnEnd } from './helpers.js';

const gateways: Awaited<ReturnType<typeof startGateway>>[] = [];
afterEach(async () => {
  await Promise.all(gateways.splice(0).map((g) => g.cleanup()));
});

async function conversation() {
  const gateway = await startGateway();
  gateways.push(gateway);
  const client = await connect(gateway);
  const sessionId = await createSession(client, 'fake');
  client.send({ type: 'prompt.send', sessionId, text: 'hello' });
  await untilTurnEnd(client, sessionId);
  return { gateway, client, sessionId };
}

const texts = (events: Awaited<ReturnType<typeof untilTurnEnd>>) =>
  events
    .flatMap((m) => (m.type === 'event' && m.event.type === 'message_delta' ? [m.event.text] : []))
    .join('');

describe('session.switchAgent', () => {
  it('replays the transcript to the new agent', async () => {
    const { client, sessionId } = await conversation();
    const before = client.received.length;
    client.send({ type: 'session.switchAgent', sessionId, toAgentId: 'fake2', strategy: 'replay' });
    const marker = await client.next('session.item', (m) => m.item.kind === 'agent_switched');
    expect(marker.item).toMatchObject({ from: 'fake', to: 'fake2', strategy: 'replay' });
    const events = (await untilTurnEnd(client, sessionId)).filter(
      (m) => client.received.indexOf(m) > before,
    );
    const echoed = texts(events);
    // The fake agent echoes the context prompt it received.
    expect(echoed).toContain('<previous-conversation-context>');
    expect(echoed).toContain('User: hello');
    expect(echoed).toContain('Assistant (Fake): Hello');
    expect(echoed).toContain('do NOT have that assistant’s internal state');

    client.send({ type: 'session.open', sessionId });
    expect((await client.next('session.history')).agentId).toBe('fake2');
    await client.close();
  });

  it('asks the previous agent for a summary', async () => {
    const { client, sessionId } = await conversation();
    client.send({
      type: 'session.switchAgent',
      sessionId,
      toAgentId: 'fake2',
      strategy: 'summary',
    });
    await client.next('session.item', (m) => m.item.kind === 'agent_switched');
    const echoed = texts(await untilTurnEnd(client, sessionId));
    expect(echoed).toContain('a summary written by that assistant');
    expect(echoed).toContain('echo:Summarize our conversation');
    await client.close();
  });

  it('starts fresh without sending context', async () => {
    const { client, sessionId } = await conversation();
    client.send({ type: 'session.switchAgent', sessionId, toAgentId: 'fake2', strategy: 'fresh' });
    await client.next('session.item', (m) => m.item.kind === 'agent_switched');
    client.send({ type: 'prompt.send', sessionId, text: 'who' });
    const events = await untilTurnEnd(client, sessionId);
    expect(texts(events.slice(-2))).toBe('echo:who');
    await client.close();
  });

  it('refuses to switch while busy or to the same or unknown agent', async () => {
    const { client, sessionId } = await conversation();
    client.send({ type: 'session.switchAgent', sessionId, toAgentId: 'fake', strategy: 'fresh' });
    expect(await client.next('error')).toMatchObject({ code: 'same_agent' });
    client.send({ type: 'session.switchAgent', sessionId, toAgentId: 'ghost', strategy: 'fresh' });
    expect(await client.next('error')).toMatchObject({ code: 'unknown_agent' });
    client.send({ type: 'prompt.send', sessionId, text: 'slow' });
    await client.next('event', (m) => m.event.type === 'message_delta');
    client.send({ type: 'session.switchAgent', sessionId, toAgentId: 'fake2', strategy: 'fresh' });
    expect(await client.next('error')).toMatchObject({ code: 'session_busy' });
    client.send({ type: 'prompt.cancel', sessionId });
    await client.close();
  });
});

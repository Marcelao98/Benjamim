import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

describe('sessions', () => {
  it('validates cwd', async () => {
    const root = await mkdtemp(join(tmpdir(), 'benjamim-root-'));
    const gateway = await start({ server: { allowedRoots: [root] } });
    const client = await connect(gateway);
    for (const [cwd, code] of [
      ['relative/dir', 'invalid_cwd'],
      ['/does/not/exist', 'invalid_cwd'],
      [tmpdir(), 'cwd_not_allowed'],
    ] as const) {
      client.send({ type: 'session.create', agentId: 'fake', cwd });
      expect(await client.next('error')).toMatchObject({ code });
    }
    client.send({ type: 'session.create', agentId: 'off', cwd: root });
    expect(await client.next('error')).toMatchObject({ code: 'unknown_agent' });
    expect(await createSession(client, 'fake', root)).toMatch(/^[0-9a-f-]{36}$/);
    await client.close();
    await rm(root, { recursive: true, force: true });
  });

  it('streams a turn with Benjamim session ids and persists the transcript', async () => {
    const gateway = await start();
    const client = await connect(gateway);
    const sessionId = await createSession(client);
    client.send({ type: 'prompt.send', sessionId, text: 'hello' });
    const user = await client.next('session.item');
    expect(user.item).toMatchObject({ kind: 'user', text: 'hello' });
    const events = await untilTurnEnd(client, sessionId);
    expect(events.map((m) => m.type === 'event' && m.event.type)).toEqual([
      'thought_delta',
      'message_delta',
      'message_delta',
      'turn_end',
    ]);
    await gateway.close();
    const lines = (await readFile(join(gateway.historyDir, `${sessionId}.jsonl`), 'utf8'))
      .trim()
      .split('\n');
    expect(lines.map((l) => JSON.parse(l).kind)).toEqual([
      'user',
      'event',
      'event',
      'event',
      'event',
    ]);
    const meta = JSON.parse(
      await readFile(join(gateway.historyDir, `${sessionId}.meta.json`), 'utf8'),
    );
    expect(meta).toMatchObject({
      sessionId,
      agentId: 'fake',
      title: 'hello',
      agentSessionId: 'fake-1',
    });
  });

  it('runs one turn at a time per session and cancels the running one', async () => {
    const gateway = await start();
    const client = await connect(gateway);
    const sessionId = await createSession(client);
    client.send({ type: 'prompt.send', sessionId, text: 'slow' });
    client.send({ type: 'prompt.send', sessionId, text: 'hello' });
    await client.next('event', (m) => m.event.type === 'message_delta');
    client.send({ type: 'prompt.cancel', sessionId });
    const first = await client.next('event', (m) => m.event.type === 'turn_end');
    expect(first.event).toMatchObject({ stopReason: 'cancelled' });
    const second = await client.next('event', (m) => m.event.type === 'turn_end');
    expect(second.event).toMatchObject({ stopReason: 'end_turn' });
    const texts = client.received.flatMap((m) =>
      m.type === 'event' && m.event.type === 'message_delta' ? [m.event.text] : [],
    );
    expect(texts.slice(-2)).toEqual(['Hel', 'lo']);
    await client.close();
  });

  it('lists sessions and reopens them after a server restart', async () => {
    const historyDir = await mkdtemp(join(tmpdir(), 'benjamim-restart-'));
    const first = await start({ historyDir });
    let client = await connect(first);
    const sessionId = await createSession(client);
    client.send({ type: 'prompt.send', sessionId, text: 'hello' });
    await untilTurnEnd(client, sessionId);
    await first.cleanup();
    gateways.splice(gateways.indexOf(first), 1);

    const second = await start({ historyDir });
    client = await connect(second);
    client.send({ type: 'session.list' });
    expect((await client.next('sessions')).sessions).toMatchObject([
      { sessionId, agentId: 'fake', title: 'hello' },
    ]);
    client.send({ type: 'session.open', sessionId });
    const history = await client.next('session.history');
    expect(history.items.map((i) => i.kind)).toEqual(['user', 'event', 'event', 'event', 'event']);
    client.send({ type: 'prompt.send', sessionId, text: 'again' });
    const events = await untilTurnEnd(client, sessionId);
    expect(events.at(-2)).toMatchObject({ event: { type: 'message_delta', text: 'echo:again' } });
    await client.close();
    await second.cleanup();
    await rm(historyDir, { recursive: true, force: true });
  });

  it('lets a reconnecting client resume a running turn from history', async () => {
    const gateway = await start();
    const a = await connect(gateway);
    const sessionId = await createSession(a);
    a.send({ type: 'prompt.send', sessionId, text: 'slow' });
    await a.next('event', (m) => m.event.type === 'message_delta');
    await a.close();

    const b = await connect(gateway);
    b.send({ type: 'session.open', sessionId });
    const history = await b.next('session.history');
    const replayed = history.items.filter((i) => i.kind === 'event').length;
    expect(replayed).toBeGreaterThan(0);
    await b.next('event', (m) => m.event.type === 'message_delta');
    b.send({ type: 'prompt.cancel', sessionId });
    expect((await b.next('event', (m) => m.event.type === 'turn_end')).event).toMatchObject({
      stopReason: 'cancelled',
    });
    await b.close();
  });

  it('closes an interrupted turn when loading its history after a crash', async () => {
    const historyDir = await mkdtemp(join(tmpdir(), 'benjamim-interrupted-'));
    const first = await start({ historyDir });
    let client = await connect(first);
    const sessionId = await createSession(client);
    client.send({ type: 'prompt.send', sessionId, text: 'slow' });
    await client.next('event', (m) => m.event.type === 'message_delta');
    // Simulate a hard stop: flush what we have, then drop the in-memory turn end.
    const { HistoryStore } = await import('../src/history.js');
    await first.cleanup();
    gateways.splice(gateways.indexOf(first), 1);
    const store = new HistoryStore(historyDir);
    const items = (await store.read(sessionId)).filter(
      (i) => !(i.kind === 'event' && i.event.type === 'turn_end'),
    );
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      join(historyDir, `${sessionId}.jsonl`),
      `${items.map((i) => JSON.stringify(i)).join('\n')}\n`,
    );

    const second = await start({ historyDir });
    client = await connect(second);
    client.send({ type: 'session.open', sessionId });
    const history = await client.next('session.history');
    expect(history.items.slice(-2)).toMatchObject([
      { kind: 'event', event: { type: 'error', code: 'interrupted' } },
      { kind: 'event', event: { type: 'turn_end', stopReason: 'cancelled' } },
    ]);
    await client.close();
    await second.cleanup();
    await rm(historyDir, { recursive: true, force: true });
  });

  it('cancels a turn that exceeds turnTimeoutMs', async () => {
    const gateway = await start({ server: { turnTimeoutMs: 200 } });
    const client = await connect(gateway);
    const sessionId = await createSession(client);
    client.send({ type: 'prompt.send', sessionId, text: 'slow' });
    const events = await untilTurnEnd(client, sessionId);
    expect(
      events.some(
        (m) => m.type === 'event' && m.event.type === 'error' && m.event.code === 'turn_timeout',
      ),
    ).toBe(true);
    expect(events.at(-1)).toMatchObject({ event: { stopReason: 'cancelled' } });
    await client.close();
  });

  it('rejects prompts for unknown sessions', async () => {
    const gateway = await start();
    const client = await connect(gateway);
    client.send({ type: 'prompt.send', sessionId: 'nope', text: 'hi', reqId: 'p1' });
    expect(await client.next('error')).toMatchObject({
      code: 'unknown_session',
      reqId: 'p1',
      sessionId: 'nope',
    });
    client.send({ type: 'session.open', sessionId: '../../etc/passwd' });
    expect(await client.next('error')).toMatchObject({ code: 'unknown_session' });
    await client.close();
  });
});

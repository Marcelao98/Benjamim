import { fileURLToPath } from 'node:url';
import type { AgentConfig, AgentEvent, AgentState } from '@benjamim/core';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpAdapter, AdapterError } from '../src/index.js';

const fakeAgent = fileURLToPath(new URL('./fake-agent.ts', import.meta.url));
const config: AgentConfig = {
  id: 'fake',
  label: 'Fake',
  kind: 'acp',
  command: process.execPath,
  args: [fakeAgent],
};

const adapters: AcpAdapter[] = [];
function makeAdapter(
  env: Record<string, string> = {},
  extra: Partial<ConstructorParameters<typeof AcpAdapter>[0]> = {},
) {
  const states: AgentState[] = [];
  const adapter = new AcpAdapter({
    config,
    env: { ...process.env, ...env },
    onStatus: (s) => states.push(s),
    ...extra,
  });
  adapters.push(adapter);
  return { adapter, states };
}

async function collect(iterable: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const e of iterable) events.push(e);
  return events;
}

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((a) => a.stop()));
});

describe('AcpAdapter', () => {
  it('starts, reports capabilities and creates a session', async () => {
    const { adapter, states } = makeAdapter();
    const caps = await adapter.start();
    expect(caps).toEqual({ loadSession: true, images: true });
    const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
    expect(sessionId).toBe('fake-1');
    expect(adapter.capabilities).toMatchObject({
      modes: [
        { id: 'ask', label: 'Ask' },
        { id: 'code', label: 'Code' },
      ],
      models: [
        { id: 'fast', label: 'Fast' },
        { id: 'smart', label: 'Smart' },
      ],
    });
    expect(states).toEqual(['starting', 'ready']);
  });

  it('streams a prompt and ends with turn_end', async () => {
    const { adapter, states } = makeAdapter();
    await adapter.start();
    const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
    const events = await collect(adapter.prompt(sessionId, { text: 'hello' }));
    expect(events.map((e) => e.type)).toEqual([
      'thought_delta',
      'message_delta',
      'message_delta',
      'turn_end',
    ]);
    const deltas = events.filter((e) => e.type === 'message_delta');
    expect(deltas.map((d) => d.text).join('')).toBe('Hello');
    expect(new Set(deltas.map((d) => d.messageId)).size).toBe(1);
    expect(events.at(-1)).toEqual({ type: 'turn_end', sessionId, stopReason: 'end_turn' });
    expect(states).toEqual(['starting', 'ready', 'busy', 'ready']);
  });

  it('translates tool calls, plans and diffs, splitting messages around tools', async () => {
    const { adapter } = makeAdapter();
    await adapter.start();
    const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
    const events = await collect(adapter.prompt(sessionId, { text: 'tool' }));
    expect(events.map((e) => e.type)).toEqual([
      'message_delta',
      'plan',
      'tool_call',
      'tool_update',
      'tool_call',
      'message_delta',
      'turn_end',
    ]);
    expect(events[1]).toEqual({
      type: 'plan',
      sessionId,
      entries: [{ text: 'edit file', status: 'in_progress' }],
    });
    expect(events[2]).toEqual({
      type: 'tool_call',
      sessionId,
      toolCallId: 't1',
      title: 'Edit /tmp/a.txt',
      kind: 'edit',
      status: 'pending',
      rawInput: { path: '/tmp/a.txt' },
      locations: ['/tmp/a.txt'],
    });
    expect(events[3]).toEqual({
      type: 'tool_update',
      sessionId,
      toolCallId: 't1',
      status: 'completed',
      content: [
        { type: 'diff', path: '/tmp/a.txt', oldText: 'old', newText: 'new' },
        { type: 'text', text: 'done' },
      ],
    });
    expect(events[4]).toMatchObject({ kind: 'other', status: 'pending' });
    const [before, after] = events.filter((e) => e.type === 'message_delta');
    expect(before?.messageId).not.toBe(after?.messageId);
  });

  it.each([
    ['yes', 'chose:yes', 'end_turn'],
    ['no', 'chose:no', 'end_turn'],
    ['cancelled', 'chose:cancelled', 'cancelled'],
  ] as const)(
    'forwards permission requests and the answer %s',
    async (answer, text, stopReason) => {
      const { adapter } = makeAdapter();
      await adapter.start();
      const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
      const events: AgentEvent[] = [];
      for await (const e of adapter.prompt(sessionId, { text: 'permission' })) {
        events.push(e);
        if (e.type === 'permission_request') {
          expect(e).toMatchObject({ title: 'Run rm -rf build', toolCallId: 't9' });
          expect(e.options.map((o) => o.kind)).toEqual(['allow_once', 'reject_once']);
          adapter.respondPermission(e.requestId, answer);
        }
      }
      expect(events.find((e) => e.type === 'message_delta')).toMatchObject({ text });
      expect(events.at(-1)).toMatchObject({ type: 'turn_end', stopReason });
    },
  );

  it('upserts tool metadata and shows the permission diff before asking', async () => {
    const { adapter } = makeAdapter();
    await adapter.start();
    const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
    const events: AgentEvent[] = [];
    for await (const e of adapter.prompt(sessionId, { text: 'edit' })) {
      events.push(e);
      if (e.type === 'permission_request') adapter.respondPermission(e.requestId, 'ok');
    }
    expect(events.map((e) => e.type)).toEqual([
      'tool_call',
      'tool_call',
      'tool_update',
      'tool_call',
      'tool_update',
      'permission_request',
      'tool_update',
      'message_delta',
      'turn_end',
    ]);
    expect(events[0]).not.toHaveProperty('rawInput');
    expect(events[1]).toMatchObject({
      type: 'tool_call',
      title: 'Edit notes.txt',
      kind: 'edit',
      status: 'in_progress',
      locations: ['/tmp/notes.txt'],
      rawInput: { oldString: 'a', newString: 'b' },
    });
    // Before the request: the card gets the diff (title from the request, status untouched).
    expect(events[3]).toMatchObject({
      type: 'tool_call',
      title: '/tmp/notes.txt',
      status: 'in_progress',
    });
    expect(events[4]).toEqual({
      type: 'tool_update',
      sessionId,
      toolCallId: 'e1',
      content: [{ type: 'diff', path: '/tmp/notes.txt', oldText: 'a', newText: 'b' }],
    });
  });

  it('cancels a running turn', async () => {
    const { adapter } = makeAdapter();
    await adapter.start();
    const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
    const events: AgentEvent[] = [];
    for await (const e of adapter.prompt(sessionId, { text: 'slow' })) {
      events.push(e);
      if (events.length === 3) await adapter.cancel(sessionId);
    }
    expect(events.length).toBeLessThan(50);
    expect(events.at(-1)).toEqual({ type: 'turn_end', sessionId, stopReason: 'cancelled' });
  });

  it('cancels the agent turn when the consumer stops iterating', async () => {
    const { adapter } = makeAdapter();
    await adapter.start();
    const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
    for await (const e of adapter.prompt(sessionId, { text: 'slow' })) {
      if (e.type === 'message_delta') break;
    }
    // The session is free again once the agent acknowledges the cancel.
    await expect
      .poll(async () => {
        try {
          return (await collect(adapter.prompt(sessionId, { text: 'hello' }))).at(-1)?.type;
        } catch {
          return 'busy';
        }
      })
      .toBe('turn_end');
  });

  it('rejects a second concurrent prompt on the same session', async () => {
    const { adapter } = makeAdapter();
    await adapter.start();
    const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
    const first = collect(adapter.prompt(sessionId, { text: 'slow' }));
    expect(() => adapter.prompt(sessionId, { text: 'hello' })).toThrow(AdapterError);
    await adapter.cancel(sessionId);
    await first;
  });

  it('turns a rejected prompt into error + turn_end', async () => {
    const { adapter } = makeAdapter();
    await adapter.start();
    const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
    const events = await collect(adapter.prompt(sessionId, { text: 'fail' }));
    expect(events.slice(-2)).toEqual([
      {
        type: 'error',
        sessionId,
        agentId: 'fake',
        code: 'acp_-32603',
        message: 'usage limit exceeded',
      },
      { type: 'turn_end', sessionId, stopReason: 'refusal' },
    ]);
  });

  it('reports a crash during a turn and ends the stream', async () => {
    const exits: { code: number | null; expected: boolean }[] = [];
    const { adapter, states } = makeAdapter({}, { onExit: (e) => exits.push(e) });
    await adapter.start();
    const { sessionId } = await adapter.newSession({ cwd: process.cwd() });
    const events = await collect(adapter.prompt(sessionId, { text: 'crash' }));
    expect(events.at(-2)).toMatchObject({ type: 'error', code: 'agent_crashed' });
    expect(events.at(-1)).toMatchObject({ type: 'turn_end', stopReason: 'refusal' });
    await expect.poll(() => exits).toEqual([{ code: 3, signal: null, expected: false }]);
    expect(states.at(-1)).toBe('crashed');
    expect(adapter.pid).toBeUndefined();
  });

  it('sets mode and model through config options', async () => {
    const { adapter } = makeAdapter();
    await adapter.start();
    const { sessionId } = await adapter.newSession({
      cwd: process.cwd(),
      mode: 'code',
      model: 'smart',
    });
    await adapter.setMode(sessionId, 'ask');
    await expect(adapter.setModel(sessionId, 'nope')).resolves.toBeUndefined();
  });

  it('loads sessions when supported', async () => {
    const { adapter } = makeAdapter();
    await adapter.start();
    await expect(
      adapter.loadSession({ sessionId: 'fake-1', cwd: process.cwd() }),
    ).resolves.toBeUndefined();
  });

  it('authenticates when session/new requires it', async () => {
    const { adapter } = makeAdapter({ FAKE_REQUIRE_AUTH: '1', FAKE_AUTH_OK: '1' });
    const caps = await adapter.start();
    expect(caps.authMethods).toEqual([{ id: 'fake-login', label: 'Fake login' }]);
    await expect(adapter.newSession({ cwd: process.cwd() })).resolves.toEqual({
      sessionId: 'fake-1',
    });
  });

  it('explains when login is needed and authenticate fails', async () => {
    const { adapter } = makeAdapter({ FAKE_REQUIRE_AUTH: '1' });
    await adapter.start();
    await expect(adapter.newSession({ cwd: process.cwd() })).rejects.toMatchObject({
      code: 'auth_required',
    });
  });

  it('fails clearly when the command does not exist', async () => {
    const adapter = new AcpAdapter({ config: { ...config, command: '/nonexistent/agent' } });
    adapters.push(adapter);
    await expect(adapter.start()).rejects.toMatchObject({ code: 'spawn_failed' });
    expect(adapter.status).toBe('crashed');
  });

  it('times out an agent that never answers initialize', async () => {
    const { adapter } = makeAdapter({ FAKE_SILENT: '1' }, { initializeTimeoutMs: 300 });
    await expect(adapter.start()).rejects.toMatchObject({ code: 'initialize_timeout' });
    expect(adapter.pid).toBeUndefined();
  });

  it('stops the process cleanly', async () => {
    const exits: { expected: boolean }[] = [];
    const { adapter, states } = makeAdapter(
      {},
      { onStderr: () => undefined, onExit: (e) => exits.push(e) },
    );
    await adapter.start();
    const pid = adapter.pid as number;
    await adapter.stop();
    expect(() => process.kill(pid, 0)).toThrow();
    expect(states.at(-1)).toBe('stopped');
    expect(exits[0]?.expected).toBe(true);
    expect(() => adapter.prompt('fake-1', { text: 'x' })).toThrow(/not running/);
  });
});

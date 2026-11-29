// A scripted ACP agent over stdio for tests. The prompt text selects the scenario.
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cancelled = new Set<string>();
let counter = 0;
const requireAuth = process.env.FAKE_REQUIRE_AUTH === '1';
let authenticated = false;

const configOptions = (mode: string, model: string): acp.SessionConfigOption[] => [
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: mode,
    options: [
      { value: 'ask', name: 'Ask' },
      { value: 'code', name: 'Code' },
    ],
  },
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: [
      {
        group: 'g',
        name: 'Group',
        options: [
          { value: 'fast', name: 'Fast' },
          { value: 'smart', name: 'Smart' },
        ],
      },
    ],
  },
];

const app = acp
  .agent({ name: 'fake-agent' })
  .onRequest('initialize', () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
    authMethods: requireAuth ? [{ id: 'fake-login', name: 'Fake login' }] : [],
    agentInfo: { name: 'fake-agent', version: '1.0.0' },
  }))
  .onRequest('authenticate', ({ params }) => {
    if (params.methodId === 'fake-login' && process.env.FAKE_AUTH_OK === '1') authenticated = true;
    else throw acp.RequestError.invalidParams(undefined, 'login failed');
  })
  .onRequest('session/new', () => {
    if (requireAuth && !authenticated)
      throw new acp.RequestError(-32000, 'Authentication required');
    counter += 1;
    return { sessionId: `fake-${counter}`, configOptions: configOptions('ask', 'fast') };
  })
  .onRequest('session/load', () => ({}))
  .onRequest('session/set_config_option', ({ params }) => {
    const value = 'value' in params ? String(params.value) : 'ask';
    return {
      configOptions: configOptions(
        params.configId === 'mode' ? value : 'ask',
        params.configId === 'model' ? value : 'fast',
      ),
    };
  })
  .onNotification('session/cancel', ({ params }) => {
    cancelled.add(params.sessionId);
  })
  .onRequest('session/prompt', async ({ params, client }) => {
    const { sessionId } = params;
    cancelled.delete(sessionId);
    const first = params.prompt[0];
    const text = first?.type === 'text' ? first.text : '';
    const update = (u: acp.SessionUpdate) =>
      client.notify('session/update', { sessionId, update: u });
    const say = (t: string) =>
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });

    switch (text) {
      case 'hello':
        await update({
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'hmm' },
        });
        await say('Hel');
        await say('lo');
        return { stopReason: 'end_turn' };
      case 'tool':
        await say('before');
        await update({
          sessionUpdate: 'plan',
          entries: [{ content: 'edit file', priority: 'high', status: 'in_progress' }],
        });
        await update({
          sessionUpdate: 'tool_call',
          toolCallId: 't1',
          title: 'Edit /tmp/a.txt',
          kind: 'edit',
          status: 'pending',
          locations: [{ path: '/tmp/a.txt', line: 1 }],
          rawInput: { path: '/tmp/a.txt' },
        });
        await update({
          sessionUpdate: 'tool_call_update',
          toolCallId: 't1',
          status: 'completed',
          content: [
            { type: 'diff', path: '/tmp/a.txt', oldText: 'old', newText: 'new' },
            { type: 'content', content: { type: 'text', text: 'done' } },
          ],
        });
        await update({
          sessionUpdate: 'tool_call',
          toolCallId: 't2',
          title: 'Switch',
          kind: 'switch_mode',
        });
        await update({ sessionUpdate: 'usage_update', used: 1, size: 2 } as acp.SessionUpdate);
        await say('after');
        return { stopReason: 'end_turn' };
      case 'permission': {
        const res = await client.request('session/request_permission', {
          sessionId,
          toolCall: { toolCallId: 't9', title: 'Run rm -rf build' },
          options: [
            { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'no', name: 'Reject', kind: 'reject_once' },
          ],
        });
        await say(
          res.outcome.outcome === 'selected' ? `chose:${res.outcome.optionId}` : 'chose:cancelled',
        );
        return { stopReason: res.outcome.outcome === 'cancelled' ? 'cancelled' : 'end_turn' };
      }
      case 'slow':
        for (let i = 0; i < 200; i += 1) {
          if (cancelled.has(sessionId)) return { stopReason: 'cancelled' };
          await say(`${i} `);
          await sleep(20);
        }
        return { stopReason: 'end_turn' };
      case 'crash':
        await say('bye');
        process.exit(3);
        break;
      case 'fail':
        await say('limit reached');
        throw new acp.RequestError(-32603, 'Internal error', { message: 'usage limit exceeded' });
      case 'edit': {
        await update({
          sessionUpdate: 'tool_call',
          toolCallId: 'e1',
          title: 'edit',
          kind: 'edit',
          status: 'pending',
          rawInput: {},
        });
        await update({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'e1',
          status: 'in_progress',
          title: 'Edit notes.txt',
          locations: [{ path: '/tmp/notes.txt' }],
          rawInput: { oldString: 'a', newString: 'b' },
        });
        const res = await client.request('session/request_permission', {
          sessionId,
          toolCall: {
            toolCallId: 'e1',
            title: '/tmp/notes.txt',
            content: [{ type: 'diff', path: '/tmp/notes.txt', oldText: 'a', newText: 'b' }],
          },
          options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }],
        });
        await update({ sessionUpdate: 'tool_call_update', toolCallId: 'e1', status: 'completed' });
        await say(res.outcome.outcome);
        return { stopReason: 'end_turn' };
      }
      case 'echo-mode':
        await say('ok');
        return { stopReason: 'end_turn' };
    }
    await say(`echo:${text}`);
    return { stopReason: 'end_turn' };
  });

if (process.env.FAKE_SILENT === '1') {
  // Never answers: used to test the initialize timeout.
  setInterval(() => undefined, 1000);
} else {
  process.stderr.write('fake-agent ready\n');
  app.connect(
    acp.ndJsonStream(
      Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
      Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    ),
  );
}

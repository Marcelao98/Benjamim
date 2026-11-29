import { describe, expect, it } from 'vitest';
import {
  agentEventSchema,
  benjamimConfigSchema,
  PROTOCOL_VERSION,
  parseClientMessage,
  parseServerMessage,
} from '../src/index.js';

describe('benjamimConfigSchema', () => {
  const agent = { id: 'opencode', label: 'OpenCode', kind: 'acp', command: 'opencode' };

  it('applies server defaults', () => {
    const config = benjamimConfigSchema.parse({ agents: [agent] });
    expect(config.server).toMatchObject({ host: '127.0.0.1', port: 7777 });
    expect(config.server.permissionTimeoutMs).toBe(300_000);
  });

  it('rejects non-loopback hosts', () => {
    const result = benjamimConfigSchema.safeParse({ server: { host: '0.0.0.0' }, agents: [agent] });
    expect(result.success).toBe(false);
  });

  it('rejects duplicate agent ids', () => {
    const result = benjamimConfigSchema.safeParse({ agents: [agent, agent] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('duplicate agent id');
  });

  it('rejects unsupported kinds and bad ids', () => {
    expect(
      benjamimConfigSchema.safeParse({ agents: [{ ...agent, kind: 'command' }] }).success,
    ).toBe(false);
    expect(benjamimConfigSchema.safeParse({ agents: [{ ...agent, id: 'Bad Id' }] }).success).toBe(
      false,
    );
  });

  it('requires absolute allowedRoots', () => {
    const result = benjamimConfigSchema.safeParse({
      server: { allowedRoots: ['relative/path'] },
      agents: [agent],
    });
    expect(result.success).toBe(false);
  });
});

describe('agentEventSchema', () => {
  it('accepts every event type', () => {
    const events = [
      { type: 'message_delta', sessionId: 's', messageId: 'm', text: 'hi' },
      { type: 'thought_delta', sessionId: 's', messageId: 'm', text: 'hm' },
      { type: 'tool_call', sessionId: 's', toolCallId: 't', title: 'Read', status: 'pending' },
      {
        type: 'tool_update',
        sessionId: 's',
        toolCallId: 't',
        content: [{ type: 'diff', path: '/a', newText: 'x' }],
      },
      { type: 'plan', sessionId: 's', entries: [{ text: 'a', status: 'pending' }] },
      {
        type: 'permission_request',
        sessionId: 's',
        requestId: 'r',
        title: 'Run ls',
        options: [{ optionId: 'o', name: 'Allow', kind: 'allow_once' }],
      },
      { type: 'turn_end', sessionId: 's', stopReason: 'end_turn' },
      { type: 'status', agentId: 'a', state: 'ready' },
      { type: 'error', code: 'x', message: 'boom' },
    ];
    for (const event of events) expect(agentEventSchema.parse(event)).toEqual(event);
  });

  it('rejects unknown tool kinds', () => {
    const bad = {
      type: 'tool_call',
      sessionId: 's',
      toolCallId: 't',
      title: 'x',
      status: 'pending',
      kind: 'switch_mode',
    };
    expect(agentEventSchema.safeParse(bad).success).toBe(false);
  });
});

describe('parseClientMessage', () => {
  it('parses a valid hello', () => {
    const raw = JSON.stringify({
      type: 'hello',
      token: 't',
      clientVersion: '0.0.0',
      protocolVersion: PROTOCOL_VERSION,
    });
    expect(parseClientMessage(raw)).toMatchObject({ ok: true, value: { type: 'hello' } });
  });

  it('reports invalid JSON', () => {
    expect(parseClientMessage('{nope')).toMatchObject({ ok: false, code: 'bad_json' });
  });

  it('reports unknown message types clearly', () => {
    const result = parseClientMessage(JSON.stringify({ type: 'shell.exec', cmd: 'rm -rf /' }));
    expect(result).toEqual({
      ok: false,
      code: 'unknown_message',
      message: 'unknown message type "shell.exec"',
    });
  });

  it('reports invalid fields with their path', () => {
    const result = parseClientMessage(
      JSON.stringify({ type: 'prompt.send', sessionId: 's', text: '' }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('invalid_message');
      expect(result.message).toContain('text');
    }
  });

  it('accepts every client message type', () => {
    const messages = [
      { type: 'agents.list' },
      { type: 'session.create', agentId: 'a', cwd: '/tmp' },
      { type: 'session.list' },
      { type: 'session.open', sessionId: 's' },
      { type: 'session.close', sessionId: 's' },
      { type: 'prompt.send', sessionId: 's', text: 'hi', reqId: '1' },
      { type: 'prompt.cancel', sessionId: 's' },
      { type: 'permission.respond', requestId: 'r', optionId: 'cancelled' },
      { type: 'session.switchAgent', sessionId: 's', toAgentId: 'b', strategy: 'replay' },
    ];
    for (const m of messages) expect(parseClientMessage(JSON.stringify(m)).ok).toBe(true);
  });
});

describe('parseServerMessage', () => {
  it('parses an event message', () => {
    const raw = JSON.stringify({
      type: 'event',
      event: { type: 'turn_end', sessionId: 's', stopReason: 'cancelled' },
    });
    expect(parseServerMessage(raw).ok).toBe(true);
  });

  it('parses a history message', () => {
    const raw = JSON.stringify({
      type: 'session.history',
      sessionId: 's',
      agentId: 'a',
      items: [
        { kind: 'user', id: 'u1', text: 'hi', at: 1 },
        { kind: 'agent_switched', from: 'a', to: 'b', strategy: 'fresh', at: 2 },
      ],
    });
    expect(parseServerMessage(raw).ok).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import {
  type AgentEvent,
  createChatState,
  type HistoryItem,
  reduceChat,
  reduceHistory,
} from '../src/index.js';

const ev = (event: AgentEvent): HistoryItem => ({ kind: 'event', event, at: 0 });
const user = (id: string, text: string): HistoryItem => ({ kind: 'user', id, text, at: 0 });

describe('reduceChat', () => {
  it('marks the session busy on a user prompt and idle on turn_end', () => {
    let state = reduceChat(createChatState('s', 'a'), user('u1', 'hi'));
    expect(state.busy).toBe(true);
    expect(state.items).toEqual([{ key: 'user:u1', type: 'user', text: 'hi' }]);
    state = reduceChat(state, ev({ type: 'turn_end', sessionId: 's', stopReason: 'end_turn' }));
    expect(state.busy).toBe(false);
    expect(state.lastStopReason).toBe('end_turn');
  });

  it('concatenates deltas of the same message and keeps other items by reference', () => {
    let state = reduceChat(createChatState('s', 'a'), user('u1', 'hi'));
    const userItem = state.items[0];
    for (const text of ['Hel', 'lo', '!']) {
      state = reduceChat(
        state,
        ev({ type: 'message_delta', sessionId: 's', messageId: 'm1', text }),
      );
    }
    expect(state.items).toHaveLength(2);
    expect(state.items[1]).toMatchObject({ type: 'assistant', text: 'Hello!' });
    expect(state.items[0]).toBe(userItem);
  });

  it('keeps thoughts and messages with the same messageId apart', () => {
    const state = reduceHistory('s', 'a', [
      ev({ type: 'thought_delta', sessionId: 's', messageId: 'm', text: 'thinking' }),
      ev({ type: 'message_delta', sessionId: 's', messageId: 'm', text: 'answer' }),
    ]);
    expect(state.items.map((i) => i.type)).toEqual(['thought', 'assistant']);
  });

  it('creates and updates tool calls', () => {
    const state = reduceHistory('s', 'a', [
      ev({
        type: 'tool_call',
        sessionId: 's',
        toolCallId: 't1',
        title: 'Edit',
        kind: 'edit',
        status: 'pending',
      }),
      ev({ type: 'tool_update', sessionId: 's', toolCallId: 't1', status: 'in_progress' }),
      ev({
        type: 'tool_update',
        sessionId: 's',
        toolCallId: 't1',
        status: 'completed',
        content: [{ type: 'diff', path: '/f', oldText: 'a', newText: 'b' }],
      }),
    ]);
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({
      type: 'tool',
      status: 'completed',
      kind: 'edit',
      content: [{ type: 'diff', path: '/f' }],
    });
  });

  it('treats a repeated tool_call as a metadata upsert that keeps content', () => {
    const state = reduceHistory('s', 'a', [
      ev({ type: 'tool_call', sessionId: 's', toolCallId: 't1', title: 'edit', status: 'pending' }),
      ev({
        type: 'tool_update',
        sessionId: 's',
        toolCallId: 't1',
        content: [{ type: 'text', text: 'x' }],
      }),
      ev({
        type: 'tool_call',
        sessionId: 's',
        toolCallId: 't1',
        title: 'Edit a.ts',
        status: 'in_progress',
        locations: ['/a.ts'],
      }),
    ]);
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({
      title: 'Edit a.ts',
      status: 'in_progress',
      locations: ['/a.ts'],
      content: [{ type: 'text', text: 'x' }],
    });
  });

  it('adds a stopped marker when a turn does not end normally', () => {
    const state = reduceHistory('s', 'a', [
      user('u1', 'go'),
      ev({ type: 'turn_end', sessionId: 's', stopReason: 'end_turn' }),
      user('u2', 'again'),
      ev({ type: 'turn_end', sessionId: 's', stopReason: 'cancelled' }),
    ]);
    expect(state.items.map((i) => i.type)).toEqual(['user', 'user', 'stopped']);
    expect(state.items[2]).toMatchObject({ reason: 'cancelled' });
  });

  it('ignores updates for unknown tool calls', () => {
    const before = { ...createChatState('s', 'a'), busy: true };
    const after = reduceChat(
      before,
      ev({ type: 'tool_update', sessionId: 's', toolCallId: 'x', status: 'failed' }),
    );
    expect(after).toBe(before);
  });

  it('tracks pending permissions until resolved or the turn ends', () => {
    const request = ev({
      type: 'permission_request',
      sessionId: 's',
      requestId: 'r1',
      title: 'Run ls',
      options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }],
    });
    let state = reduceHistory('s', 'a', [request, request]);
    expect(state.permissions).toHaveLength(1);
    state = reduceChat(state, {
      kind: 'permission_resolved',
      requestId: 'r1',
      optionId: 'ok',
      at: 0,
    });
    expect(state.permissions).toHaveLength(0);
    state = reduceHistory('s', 'a', [
      request,
      ev({ type: 'turn_end', sessionId: 's', stopReason: 'cancelled' }),
    ]);
    expect(state.permissions).toHaveLength(0);
  });

  it('records plans, errors and agent switches', () => {
    const state = reduceHistory('s', 'opencode', [
      ev({ type: 'plan', sessionId: 's', entries: [{ text: 'step', status: 'pending' }] }),
      ev({ type: 'error', sessionId: 's', code: 'usage_limit', message: 'limit' }),
      { kind: 'agent_switched', from: 'opencode', to: 'codex', strategy: 'replay', at: 0 },
      ev({ type: 'status', agentId: 'codex', state: 'ready' }),
    ]);
    expect(state.plan).toEqual([{ text: 'step', status: 'pending' }]);
    expect(state.agentId).toBe('codex');
    expect(state.items.map((i) => i.type)).toEqual(['error', 'agent_switched']);
  });

  it('is busy during turns without a user message (agent switch context)', () => {
    let state = reduceHistory('s', 'a', [
      { kind: 'agent_switched', from: 'a', to: 'b', strategy: 'replay', at: 0 },
    ]);
    expect(state.busy).toBe(true);
    state = reduceChat(state, ev({ type: 'turn_end', sessionId: 's', stopReason: 'end_turn' }));
    state = reduceChat(
      state,
      ev({ type: 'message_delta', sessionId: 's', messageId: 'x', text: 'hi' }),
    );
    expect(state.busy).toBe(true);
    state = reduceHistory('s', 'a', [
      { kind: 'agent_switched', from: 'a', to: 'b', strategy: 'fresh', at: 0 },
    ]);
    expect(state.busy).toBe(false);
  });

  it('clears the plan on a new prompt', () => {
    const state = reduceHistory('s', 'a', [
      ev({ type: 'plan', sessionId: 's', entries: [{ text: 'x', status: 'completed' }] }),
      user('u2', 'next'),
    ]);
    expect(state.plan).toBeNull();
  });
});

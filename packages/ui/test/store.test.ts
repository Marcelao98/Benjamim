import type { ServerMessage } from '@benjamim/core';
import { describe, expect, it } from 'vitest';
import { type BenjamimState, initialState, storeReducer } from '../src/index.js';

const server = (state: BenjamimState, message: ServerMessage) =>
  storeReducer(state, { type: 'server', message });

describe('storeReducer', () => {
  const agents: ServerMessage = {
    type: 'agents',
    agents: [
      { id: 'a', label: 'A', status: 'stopped' },
      { id: 'b', label: 'B', status: 'ready' },
    ],
  };

  it('tracks connection state and denial reasons', () => {
    const state = storeReducer(initialState, {
      type: 'connection',
      state: 'denied',
      reason: 'invalid token',
    });
    expect(state).toMatchObject({ connection: 'denied', connectionError: 'invalid token' });
  });

  it('updates agent status from status events', () => {
    const state = server(server(initialState, agents), {
      type: 'event',
      event: { type: 'status', agentId: 'a', state: 'busy' },
    });
    expect(state.agents.map((a) => a.status)).toEqual(['busy', 'ready']);
  });

  it('rebuilds a session from history and applies live events', () => {
    let state = server(initialState, {
      type: 'session.history',
      sessionId: 's1',
      agentId: 'a',
      items: [{ kind: 'user', id: 'u', text: 'hi', at: 0 }],
    });
    expect(state.sessions.s1?.busy).toBe(true);
    state = server(state, {
      type: 'event',
      event: { type: 'message_delta', sessionId: 's1', messageId: 'm', text: 'yo' },
    });
    state = server(state, {
      type: 'event',
      event: { type: 'turn_end', sessionId: 's1', stopReason: 'end_turn' },
    });
    expect(state.sessions.s1).toMatchObject({
      busy: false,
      items: [{ type: 'user' }, { type: 'assistant', text: 'yo' }],
    });
  });

  it('applies session items (agent switches, permission answers)', () => {
    let state = server(initialState, { type: 'session.created', sessionId: 's1', agentId: 'a' });
    state = server(state, {
      type: 'session.item',
      sessionId: 's1',
      item: { kind: 'agent_switched', from: 'a', to: 'b', strategy: 'replay', at: 0 },
    });
    expect(state.sessions.s1?.agentId).toBe('b');
  });

  it('ignores events for sessions it never opened and keeps other sessions by reference', () => {
    let state = server(initialState, { type: 'session.created', sessionId: 's1', agentId: 'a' });
    state = server(state, { type: 'session.created', sessionId: 's2', agentId: 'a' });
    const s2 = state.sessions.s2;
    const before = state;
    expect(
      server(before, {
        type: 'event',
        event: { type: 'turn_end', sessionId: 'other', stopReason: 'end_turn' },
      }),
    ).toBe(before);
    state = server(state, {
      type: 'event',
      event: { type: 'message_delta', sessionId: 's1', messageId: 'm', text: 'x' },
    });
    expect(state.sessions.s2).toBe(s2);
  });

  it('records request errors but not agent errors as lastError', () => {
    let state = server(initialState, {
      type: 'error',
      code: 'session_busy',
      message: 'busy',
      sessionId: 's1',
    });
    expect(state.lastError).toMatchObject({ code: 'session_busy' });
    state = storeReducer(state, { type: 'clearError' });
    state = server(state, { type: 'session.created', sessionId: 's1', agentId: 'a' });
    state = server(state, {
      type: 'event',
      event: { type: 'error', sessionId: 's1', code: 'x', message: 'y' },
    });
    expect(state.lastError).toBeNull();
    expect(state.sessions.s1?.items).toMatchObject([{ type: 'error', code: 'x' }]);
  });
});

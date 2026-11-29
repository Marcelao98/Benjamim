import {
  type AgentInfo,
  type ChatState,
  createChatState,
  reduceChat,
  reduceHistory,
  type ServerMessage,
  type SessionSummary,
} from '@benjamim/core';
import type { ConnectionState } from './client.js';

export interface BenjamimState {
  connection: ConnectionState;
  connectionError: string | null;
  agents: AgentInfo[];
  sessions: Record<string, ChatState>;
  sessionList: SessionSummary[];
  lastError: { code: string; message: string; sessionId?: string | undefined } | null;
}

export const initialState: BenjamimState = {
  connection: 'closed',
  connectionError: null,
  agents: [],
  sessions: {},
  sessionList: [],
  lastError: null,
};

export type StoreAction =
  | { type: 'connection'; state: ConnectionState; reason?: string | undefined }
  | { type: 'server'; message: ServerMessage }
  | { type: 'clearError' };

function updateSession(
  state: BenjamimState,
  sessionId: string,
  update: (chat: ChatState) => ChatState,
): BenjamimState {
  const current = state.sessions[sessionId];
  // Events for sessions this client never opened are ignored.
  if (!current) return state;
  const next = update(current);
  return next === current
    ? state
    : { ...state, sessions: { ...state.sessions, [sessionId]: next } };
}

/** Pure reducer from server messages to UI state; one session changing leaves the others untouched. */
export function storeReducer(state: BenjamimState, action: StoreAction): BenjamimState {
  if (action.type === 'connection') {
    return { ...state, connection: action.state, connectionError: action.reason ?? null };
  }
  if (action.type === 'clearError') return { ...state, lastError: null };

  const m = action.message;
  switch (m.type) {
    case 'agents':
      return { ...state, agents: m.agents };
    case 'sessions':
      return { ...state, sessionList: m.sessions };
    case 'session.created':
      return {
        ...state,
        sessions: { ...state.sessions, [m.sessionId]: createChatState(m.sessionId, m.agentId) },
      };
    case 'session.history':
      return {
        ...state,
        sessions: {
          ...state.sessions,
          [m.sessionId]: reduceHistory(m.sessionId, m.agentId, m.items),
        },
      };
    case 'session.item':
      return updateSession(state, m.sessionId, (chat) => reduceChat(chat, m.item));
    case 'event': {
      const event = m.event;
      if (event.type === 'status') {
        return {
          ...state,
          agents: state.agents.map((a) =>
            a.id === event.agentId ? { ...a, status: event.state } : a,
          ),
        };
      }
      // Agent errors become transcript items; `lastError` is only for request errors.
      return updateSession(state, event.sessionId ?? '', (chat) =>
        reduceChat(chat, { kind: 'event', event, at: Date.now() }),
      );
    }
    case 'error':
      return { ...state, lastError: { code: m.code, message: m.message, sessionId: m.sessionId } };
    case 'hello.denied':
      return { ...state, connectionError: m.reason };
    default:
      return state;
  }
}

/** Minimal external store for `useSyncExternalStore`. */
export class BenjamimStore {
  private state: BenjamimState = initialState;
  private readonly listeners = new Set<() => void>();

  getState = (): BenjamimState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  dispatch(action: StoreAction): void {
    const next = storeReducer(this.state, action);
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

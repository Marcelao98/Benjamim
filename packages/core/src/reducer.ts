import type { PermissionOption, StopReason, ToolContent, ToolKind, ToolStatus } from './events.js';
import type { HistoryItem, SwitchStrategy } from './history.js';

export type ChatItem =
  | { key: string; type: 'user'; text: string }
  | { key: string; type: 'assistant'; messageId: string; text: string }
  | { key: string; type: 'thought'; messageId: string; text: string }
  | {
      key: string;
      type: 'tool';
      toolCallId: string;
      title: string;
      kind?: ToolKind | undefined;
      status: ToolStatus;
      rawInput?: unknown;
      locations?: string[] | undefined;
      content: ToolContent[];
    }
  | { key: string; type: 'agent_switched'; from: string; to: string; strategy: SwitchStrategy }
  | { key: string; type: 'error'; code: string; message: string }
  /** A turn that ended for another reason than `end_turn`. */
  | { key: string; type: 'stopped'; reason: StopReason };

export interface PendingPermission {
  requestId: string;
  toolCallId?: string | undefined;
  title: string;
  options: PermissionOption[];
}

export interface ChatState {
  sessionId: string;
  agentId: string;
  items: ChatItem[];
  /** item key -> position in `items`, so streaming deltas are O(1) lookups. */
  index: Record<string, number>;
  busy: boolean;
  plan: { text: string; status: string }[] | null;
  permissions: PendingPermission[];
  lastStopReason: StopReason | null;
}

export function createChatState(sessionId: string, agentId: string): ChatState {
  return {
    sessionId,
    agentId,
    items: [],
    index: {},
    busy: false,
    plan: null,
    permissions: [],
    lastStopReason: null,
  };
}

function append(state: ChatState, item: ChatItem): ChatState {
  return {
    ...state,
    items: [...state.items, item],
    index: { ...state.index, [item.key]: state.items.length },
  };
}

/** Replaces one item; untouched items keep their identity (cheap memoized renders). */
function replace(state: ChatState, position: number, item: ChatItem): ChatState {
  const items = state.items.slice();
  items[position] = item;
  return { ...state, items };
}

function appendText(
  state: ChatState,
  type: 'assistant' | 'thought',
  messageId: string,
  text: string,
): ChatState {
  const key = `${type}:${messageId}`;
  const position = state.index[key];
  const current = position === undefined ? undefined : state.items[position];
  if (position === undefined || current?.type !== type) {
    return append(state, { key, type, messageId, text });
  }
  return replace(state, position, { ...current, text: current.text + text });
}

export function reduceChat(state: ChatState, item: HistoryItem): ChatState {
  switch (item.kind) {
    case 'user':
      return {
        ...append(state, { key: `user:${item.id}`, type: 'user', text: item.text }),
        busy: true,
        plan: null,
      };
    case 'agent_switched':
      return {
        ...append(state, {
          key: `switch:${state.items.length}`,
          type: 'agent_switched',
          from: item.from,
          to: item.to,
          strategy: item.strategy,
        }),
        agentId: item.to,
        // replay/summary are followed by a context turn on the new agent.
        busy: item.strategy === 'fresh' ? state.busy : true,
      };
    case 'permission_resolved':
      return {
        ...state,
        permissions: state.permissions.filter((p) => p.requestId !== item.requestId),
      };
    case 'event':
      break;
  }

  const event = item.event;
  // Any turn activity means a turn is running, even one without a user message (switch context).
  const active = event.type !== 'turn_end' && event.type !== 'status' && event.type !== 'error';
  const next = reduceEvent(active && !state.busy ? { ...state, busy: true } : state, event);
  return next;
}

function reduceEvent(
  state: ChatState,
  event: Extract<HistoryItem, { kind: 'event' }>['event'],
): ChatState {
  switch (event.type) {
    case 'message_delta':
      return appendText(state, 'assistant', event.messageId, event.text);
    case 'thought_delta':
      return appendText(state, 'thought', event.messageId, event.text);
    case 'tool_call': {
      const key = `tool:${event.toolCallId}`;
      const position = state.index[key];
      const tool: ChatItem = {
        key,
        type: 'tool',
        toolCallId: event.toolCallId,
        title: event.title,
        kind: event.kind,
        status: event.status,
        rawInput: event.rawInput,
        locations: event.locations,
        content: [],
      };
      if (position === undefined) return append(state, tool);
      // A repeated tool_call is an upsert of the metadata; content already received stays.
      const current = state.items[position];
      return replace(
        state,
        position,
        current?.type === 'tool' ? { ...tool, content: current.content } : tool,
      );
    }
    case 'tool_update': {
      const position = state.index[`tool:${event.toolCallId}`];
      const current = position === undefined ? undefined : state.items[position];
      if (position === undefined || current?.type !== 'tool') return state;
      return replace(state, position, {
        ...current,
        status: event.status ?? current.status,
        content: event.content ?? current.content,
      });
    }
    case 'plan':
      return { ...state, plan: event.entries };
    case 'permission_request':
      if (state.permissions.some((p) => p.requestId === event.requestId)) return state;
      return {
        ...state,
        permissions: [
          ...state.permissions,
          {
            requestId: event.requestId,
            toolCallId: event.toolCallId,
            title: event.title,
            options: event.options,
          },
        ],
      };
    case 'turn_end': {
      const ended = { ...state, busy: false, permissions: [], lastStopReason: event.stopReason };
      if (event.stopReason === 'end_turn') return ended;
      return append(ended, {
        key: `stopped:${state.items.length}`,
        type: 'stopped',
        reason: event.stopReason,
      });
    }
    case 'error':
      return append(state, {
        key: `error:${state.items.length}`,
        type: 'error',
        code: event.code,
        message: event.message,
      });
    case 'status':
      return state;
  }
}

export function reduceHistory(sessionId: string, agentId: string, items: HistoryItem[]): ChatState {
  return items.reduce(reduceChat, createChatState(sessionId, agentId));
}

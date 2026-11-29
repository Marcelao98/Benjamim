// Translation from ACP SDK types to Benjamim's contract. Nothing from the SDK leaks past here.
import type * as acp from '@agentclientprotocol/sdk';
import type { AgentCapabilities, AgentEvent, ToolContent, ToolKind } from '@benjamim/core';

const toolKinds = new Set<string>([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'other',
]);

export function toToolKind(kind: acp.ToolKind | null | undefined): ToolKind | undefined {
  if (kind == null) return undefined;
  return toolKinds.has(kind) ? (kind as ToolKind) : 'other';
}

export function contentBlockText(block: acp.ContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text;
    case 'resource_link':
      return `[${block.name}](${block.uri})`;
    case 'resource':
      return 'text' in block.resource ? block.resource.text : `[resource ${block.resource.uri}]`;
    default:
      return `[${block.type}]`;
  }
}

export function toToolContent(content: acp.ToolCallContent[] | null | undefined): ToolContent[] {
  if (!content) return [];
  const out: ToolContent[] = [];
  for (const item of content) {
    switch (item.type) {
      case 'content':
        out.push({ type: 'text', text: contentBlockText(item.content) });
        break;
      case 'diff':
        out.push(
          item.oldText == null
            ? { type: 'diff', path: item.path, newText: item.newText }
            : { type: 'diff', path: item.path, oldText: item.oldText, newText: item.newText },
        );
        break;
      case 'terminal':
        out.push({ type: 'terminal', terminalId: item.terminalId });
        break;
      default:
        break;
    }
  }
  return out;
}

/**
 * Tracks message ids inside one turn. Agents may omit `messageId`; text that
 * resumes after a tool call or plan starts a new message so it renders below it.
 */
export class MessageIds {
  private segment = 0;
  private broken = false;
  /** Last known tool_call per id, so metadata updates can be re-sent as a full upsert. */
  readonly tools = new Map<string, Extract<AgentEvent, { type: 'tool_call' }>>();

  private readonly turnId: string;

  constructor(turnId: string) {
    this.turnId = turnId;
  }

  text(agentMessageId: string | null | undefined): string {
    if (agentMessageId) return agentMessageId;
    if (this.broken) {
      this.segment += 1;
      this.broken = false;
    }
    return `${this.turnId}-${this.segment}`;
  }

  breakSegment(): void {
    this.broken = true;
  }
}

/** Maps one `session/update` to Benjamim events (usually one, sometimes none or two). */
export function translateUpdate(
  sessionId: string,
  update: acp.SessionUpdate,
  ids: MessageIds,
): AgentEvent[] {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
      return [
        {
          type: 'message_delta',
          sessionId,
          messageId: ids.text(update.messageId),
          text: contentBlockText(update.content),
        },
      ];
    case 'agent_thought_chunk':
      return [
        {
          type: 'thought_delta',
          sessionId,
          messageId: ids.text(update.messageId),
          text: contentBlockText(update.content),
        },
      ];
    case 'tool_call': {
      ids.breakSegment();
      const event: Extract<AgentEvent, { type: 'tool_call' }> = {
        type: 'tool_call',
        sessionId,
        toolCallId: update.toolCallId,
        title: update.title,
        status: update.status ?? 'pending',
      };
      const kind = toToolKind(update.kind);
      if (kind) event.kind = kind;
      if (update.rawInput !== undefined && !isEmptyObject(update.rawInput))
        event.rawInput = update.rawInput;
      if (update.locations?.length) event.locations = update.locations.map((l) => l.path);
      ids.tools.set(update.toolCallId, event);
      const content = toToolContent(update.content);
      return content.length
        ? [event, { type: 'tool_update', sessionId, toolCallId: update.toolCallId, content }]
        : [event];
    }
    case 'tool_call_update':
      ids.breakSegment();
      return toolUpdateEvents(sessionId, update, ids);
    case 'plan':
      ids.breakSegment();
      return [
        {
          type: 'plan',
          sessionId,
          entries: update.entries.map((e) => ({ text: e.content, status: e.status })),
        },
      ];
    default:
      return [];
  }
}

const isEmptyObject = (value: unknown) =>
  typeof value === 'object' && value !== null && Object.keys(value).length === 0;

/**
 * `tool_call_update` may change title, kind, locations or input. Benjamim's
 * `tool_update` only carries status/content, so metadata changes are re-sent
 * as a `tool_call` upsert for the same id (the reducer keeps existing content).
 */
export function toolUpdateEvents(
  sessionId: string,
  update: acp.ToolCallUpdate,
  ids: MessageIds,
): AgentEvent[] {
  const events: AgentEvent[] = [];
  const known = ids.tools.get(update.toolCallId);
  const kind = toToolKind(update.kind);
  const locations = update.locations?.length ? update.locations.map((l) => l.path) : undefined;
  const rawInput =
    update.rawInput !== undefined && !isEmptyObject(update.rawInput) ? update.rawInput : undefined;
  const metadataChanged =
    (update.title != null && update.title !== known?.title) ||
    (kind !== undefined && kind !== known?.kind) ||
    locations !== undefined ||
    rawInput !== undefined;
  if (metadataChanged) {
    const upsert: Extract<AgentEvent, { type: 'tool_call' }> = {
      type: 'tool_call',
      sessionId,
      toolCallId: update.toolCallId,
      title: update.title ?? known?.title ?? 'Tool',
      status: update.status ?? known?.status ?? 'pending',
    };
    const k = kind ?? known?.kind;
    if (k) upsert.kind = k;
    const input = rawInput ?? known?.rawInput;
    if (input !== undefined) upsert.rawInput = input;
    const locs = locations ?? known?.locations;
    if (locs) upsert.locations = locs;
    ids.tools.set(update.toolCallId, upsert);
    events.push(upsert);
  }
  const event: Extract<AgentEvent, { type: 'tool_update' }> = {
    type: 'tool_update',
    sessionId,
    toolCallId: update.toolCallId,
  };
  if (update.status) event.status = update.status;
  if (update.content) event.content = toToolContent(update.content);
  if (event.status || event.content) events.push(event);
  return events;
}

export function toCapabilities(init: acp.InitializeResponse): AgentCapabilities {
  const caps: AgentCapabilities = {
    loadSession: init.agentCapabilities?.loadSession ?? false,
    images: init.agentCapabilities?.promptCapabilities?.image ?? false,
  };
  if (init.authMethods?.length) {
    caps.authMethods = init.authMethods.map((m) => ({ id: m.id, label: m.name }));
  }
  return caps;
}

type Labeled = { id: string; label: string };

function selectOptions(option: acp.SessionConfigOption): Labeled[] {
  if (option.type !== 'select') return [];
  return option.options.flatMap((o) =>
    'group' in o
      ? o.options.map((g) => ({ id: g.value, label: g.name }))
      : [{ id: o.value, label: o.name }],
  );
}

export function findConfigOption(
  options: acp.SessionConfigOption[] | null | undefined,
  category: 'mode' | 'model',
): acp.SessionConfigOption | undefined {
  return options?.find((o) => o.category === category);
}

/** Modes/models come from `configOptions` first (OpenCode only sends those), then `modes`. */
export function sessionLists(session: {
  modes?: acp.SessionModeState | null;
  configOptions?: acp.SessionConfigOption[] | null;
}): { modes?: Labeled[]; models?: Labeled[] } {
  const out: { modes?: Labeled[]; models?: Labeled[] } = {};
  const modeOption = findConfigOption(session.configOptions, 'mode');
  const modelOption = findConfigOption(session.configOptions, 'model');
  if (modeOption) out.modes = selectOptions(modeOption);
  else if (session.modes) {
    out.modes = session.modes.availableModes.map((m) => ({ id: m.id, label: m.name }));
  }
  if (modelOption) out.models = selectOptions(modelOption);
  return out;
}

import { z } from 'zod';
import { agentCapabilitiesSchema, promptInputSchema } from './adapter.js';
import { agentEventSchema, agentStateSchema } from './events.js';
import { historyItemSchema, sessionSummarySchema, switchStrategySchema } from './history.js';

/** Bump on any breaking change to the messages below. */
export const PROTOCOL_VERSION = 1;

/** Optional correlation id; the server echoes it on direct replies and errors. */
const base = { reqId: z.string().max(64).optional() };

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('hello'),
    token: z.string(),
    clientVersion: z.string(),
    protocolVersion: z.number().int(),
  }),
  z.object({ ...base, type: z.literal('agents.list') }),
  z.object({
    ...base,
    type: z.literal('session.create'),
    agentId: z.string(),
    cwd: z.string(),
    mode: z.string().optional(),
    model: z.string().optional(),
  }),
  z.object({ ...base, type: z.literal('session.list') }),
  z.object({ ...base, type: z.literal('session.open'), sessionId: z.string() }),
  z.object({ ...base, type: z.literal('session.close'), sessionId: z.string() }),
  z.object({
    ...base,
    type: z.literal('prompt.send'),
    sessionId: z.string(),
    text: promptInputSchema.shape.text.min(1),
    attachments: promptInputSchema.shape.attachments,
  }),
  z.object({ ...base, type: z.literal('prompt.cancel'), sessionId: z.string() }),
  z.object({
    ...base,
    type: z.literal('permission.respond'),
    requestId: z.string(),
    optionId: z.string(),
  }),
  z.object({
    ...base,
    type: z.literal('session.switchAgent'),
    sessionId: z.string(),
    toAgentId: z.string(),
    strategy: switchStrategySchema,
  }),
]);

export const agentInfoSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: agentStateSchema,
  capabilities: agentCapabilitiesSchema.optional(),
});

export const serverMessageSchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('hello.ok'),
    serverVersion: z.string(),
    protocolVersion: z.number().int(),
  }),
  z.object({ ...base, type: z.literal('hello.denied'), reason: z.string() }),
  z.object({ ...base, type: z.literal('agents'), agents: z.array(agentInfoSchema) }),
  z.object({
    ...base,
    type: z.literal('session.created'),
    sessionId: z.string(),
    agentId: z.string(),
  }),
  z.object({ ...base, type: z.literal('sessions'), sessions: z.array(sessionSummarySchema) }),
  z.object({
    ...base,
    type: z.literal('session.history'),
    sessionId: z.string(),
    agentId: z.string(),
    items: z.array(historyItemSchema),
  }),
  z.object({ ...base, type: z.literal('event'), event: agentEventSchema }),
  z.object({
    ...base,
    type: z.literal('session.item'),
    sessionId: z.string(),
    item: historyItemSchema,
  }),
  z.object({
    ...base,
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
    sessionId: z.string().optional(),
  }),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type AgentInfo = z.infer<typeof agentInfoSchema>;
export type ClientMessageType = ClientMessage['type'];
export type ServerMessageType = ServerMessage['type'];

export type ParseResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

function parseWith<T>(schema: z.ZodType<T>, raw: string): ParseResult<T> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'bad_json', message: 'message is not valid JSON' };
  }
  const result = schema.safeParse(json);
  if (result.success) return { ok: true, value: result.data };
  const type = (json as { type?: unknown } | null)?.type;
  const issue = result.error.issues[0];
  if (issue?.code === 'invalid_union' && issue.path.length === 1 && issue.path[0] === 'type') {
    return {
      ok: false,
      code: 'unknown_message',
      message: `unknown message type ${JSON.stringify(type)}`,
    };
  }
  return {
    ok: false,
    code: 'invalid_message',
    message: result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; '),
  };
}

export const parseClientMessage = (raw: string): ParseResult<ClientMessage> =>
  parseWith(clientMessageSchema, raw);
export const parseServerMessage = (raw: string): ParseResult<ServerMessage> =>
  parseWith(serverMessageSchema, raw);

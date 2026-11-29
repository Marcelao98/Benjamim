import { z } from 'zod';

export const toolKindSchema = z.enum([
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
export const toolStatusSchema = z.enum(['pending', 'in_progress', 'completed', 'failed']);
export const stopReasonSchema = z.enum([
  'end_turn',
  'max_tokens',
  'max_turn_requests',
  'refusal',
  'cancelled',
]);
export const agentStateSchema = z.enum(['starting', 'ready', 'busy', 'crashed', 'stopped']);

export const permissionOptionSchema = z.object({
  optionId: z.string(),
  name: z.string(),
  kind: z.enum(['allow_once', 'allow_always', 'reject_once', 'reject_always']),
});

export const toolContentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('diff'),
    path: z.string(),
    oldText: z.string().optional(),
    newText: z.string(),
  }),
  z.object({ type: z.literal('terminal'), terminalId: z.string() }),
]);

export const agentEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message_delta'),
    sessionId: z.string(),
    messageId: z.string(),
    text: z.string(),
  }),
  z.object({
    type: z.literal('thought_delta'),
    sessionId: z.string(),
    messageId: z.string(),
    text: z.string(),
  }),
  z.object({
    type: z.literal('tool_call'),
    sessionId: z.string(),
    toolCallId: z.string(),
    title: z.string(),
    kind: toolKindSchema.optional(),
    status: toolStatusSchema,
    rawInput: z.unknown().optional(),
    locations: z.array(z.string()).optional(),
  }),
  z.object({
    type: z.literal('tool_update'),
    sessionId: z.string(),
    toolCallId: z.string(),
    status: toolStatusSchema.optional(),
    content: z.array(toolContentSchema).optional(),
  }),
  z.object({
    type: z.literal('plan'),
    sessionId: z.string(),
    entries: z.array(z.object({ text: z.string(), status: z.string() })),
  }),
  z.object({
    type: z.literal('permission_request'),
    sessionId: z.string(),
    requestId: z.string(),
    toolCallId: z.string().optional(),
    title: z.string(),
    options: z.array(permissionOptionSchema),
  }),
  z.object({ type: z.literal('turn_end'), sessionId: z.string(), stopReason: stopReasonSchema }),
  z.object({ type: z.literal('status'), agentId: z.string(), state: agentStateSchema }),
  z.object({
    type: z.literal('error'),
    sessionId: z.string().optional(),
    agentId: z.string().optional(),
    code: z.string(),
    message: z.string(),
  }),
]);

export type ToolKind = z.infer<typeof toolKindSchema>;
export type ToolStatus = z.infer<typeof toolStatusSchema>;
export type StopReason = z.infer<typeof stopReasonSchema>;
export type AgentState = z.infer<typeof agentStateSchema>;
export type PermissionOption = z.infer<typeof permissionOptionSchema>;
export type ToolContent = z.infer<typeof toolContentSchema>;
export type AgentEvent = z.infer<typeof agentEventSchema>;
export type AgentEventType = AgentEvent['type'];
/** Events that belong to a session (everything except agent-level `status`). */
export type SessionEvent = Extract<AgentEvent, { sessionId: string }>;

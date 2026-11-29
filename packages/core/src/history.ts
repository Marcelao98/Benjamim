import { z } from 'zod';
import { agentEventSchema } from './events.js';

export const switchStrategySchema = z.enum(['replay', 'summary', 'fresh']);
export type SwitchStrategy = z.infer<typeof switchStrategySchema>;

/**
 * One entry of a session transcript. The server appends these to the JSONL
 * history and the UI reduces them into chat state, so live and replayed
 * sessions go through exactly the same code path.
 */
export const historyItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), id: z.string(), text: z.string(), at: z.number() }),
  z.object({ kind: z.literal('event'), event: agentEventSchema, at: z.number() }),
  z.object({
    kind: z.literal('agent_switched'),
    from: z.string(),
    to: z.string(),
    strategy: switchStrategySchema,
    at: z.number(),
  }),
  z.object({
    kind: z.literal('permission_resolved'),
    requestId: z.string(),
    optionId: z.string(),
    at: z.number(),
  }),
]);
export type HistoryItem = z.infer<typeof historyItemSchema>;

export const sessionSummarySchema = z.object({
  sessionId: z.string(),
  agentId: z.string(),
  cwd: z.string(),
  title: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type SessionSummary = z.infer<typeof sessionSummarySchema>;

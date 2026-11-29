import { z } from 'zod';
import type { AgentEvent } from './events.js';

export const promptInputSchema = z.object({
  text: z.string(),
  attachments: z
    .array(z.object({ name: z.string(), mime: z.string(), dataBase64: z.string() }))
    .optional(),
});
export type PromptInput = z.infer<typeof promptInputSchema>;

const labeledSchema = z.object({ id: z.string(), label: z.string() });

export const agentCapabilitiesSchema = z.object({
  loadSession: z.boolean(),
  images: z.boolean(),
  modes: z.array(labeledSchema).optional(),
  models: z.array(labeledSchema).optional(),
  authMethods: z.array(labeledSchema).optional(),
});
export type AgentCapabilities = z.infer<typeof agentCapabilitiesSchema>;

/**
 * The contract every agent integration implements. Adapters translate their
 * native protocol into these calls and `AgentEvent`s; nothing outside the
 * adapter sees native types.
 */
export interface AgentAdapter {
  readonly id: string;
  /** Spawn + initialize (+ authenticate if required). */
  start(): Promise<AgentCapabilities>;
  newSession(opts: { cwd: string; mode?: string; model?: string }): Promise<{ sessionId: string }>;
  loadSession?(opts: { sessionId: string; cwd: string }): Promise<void>;
  /** Streams the turn; always ends with a `turn_end` event. */
  prompt(sessionId: string, input: PromptInput): AsyncIterable<AgentEvent>;
  cancel(sessionId: string): Promise<void>;
  respondPermission(requestId: string, optionId: string | 'cancelled'): void;
  setMode?(sessionId: string, modeId: string): Promise<void>;
  setModel?(sessionId: string, modelId: string): Promise<void>;
  /** Shuts the process down safely. */
  stop(): Promise<void>;
}

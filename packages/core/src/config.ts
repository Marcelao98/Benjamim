import { z } from 'zod';

const idSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'lowercase letters, digits, "-" or "_" (max 64)');

export const agentConfigSchema = z.object({
  id: idSchema,
  label: z.string().min(1),
  kind: z.literal('acp'),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  enabled: z.boolean().optional(),
});

/** Loopback only: the gateway must never listen on a public interface. */
export const loopbackHostSchema = z.enum(['127.0.0.1', '::1']);

export const serverConfigSchema = z.object({
  host: loopbackHostSchema.default('127.0.0.1'),
  port: z.number().int().min(0).max(65535).default(7777),
  allowedRoots: z.array(z.string().startsWith('/')).optional(),
  allowedOrigins: z.array(z.string()).optional(),
  turnTimeoutMs: z.number().int().positive().optional(),
  permissionTimeoutMs: z.number().int().positive().default(300_000),
  envAllowlist: z.array(z.string()).optional(),
});

export const benjamimConfigSchema = z
  .object({
    server: serverConfigSchema.prefault({}),
    agents: z.array(agentConfigSchema).min(1),
  })
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    for (const [i, agent] of config.agents.entries()) {
      if (seen.has(agent.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['agents', i, 'id'],
          message: `duplicate agent id "${agent.id}"`,
        });
      }
      seen.add(agent.id);
    }
  });

export type AgentConfig = z.infer<typeof agentConfigSchema>;
export type ServerConfig = z.infer<typeof serverConfigSchema>;
export type BenjamimConfig = z.infer<typeof benjamimConfigSchema>;

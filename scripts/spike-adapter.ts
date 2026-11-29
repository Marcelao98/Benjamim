// Phase 3 spike: same flow as spike.ts, but through @benjamim/adapter-acp.
// Usage: pnpm build && node scripts/spike-adapter.ts <agentId> [cwd]
import { existsSync, readFileSync } from 'node:fs';
import { AcpAdapter } from '@benjamim/adapter-acp';
import { type AgentConfig, benjamimConfigSchema } from '@benjamim/core';

const [agentId, cwdArg] = process.argv.slice(2);
const configPath = existsSync('agents.json') ? 'agents.json' : 'agents.example.json';
const config = benjamimConfigSchema.parse(JSON.parse(readFileSync(configPath, 'utf8')));
const agentConfig = config.agents.find((a: AgentConfig) => a.id === agentId);
if (!agentConfig) {
  console.error(
    `usage: node scripts/spike-adapter.ts <${config.agents.map((a) => a.id).join('|')}>`,
  );
  process.exit(2);
}
const cwd = cwdArg ?? process.cwd();
const t0 = Date.now();
const log = (...rest: unknown[]) =>
  console.log(`[${String(Date.now() - t0).padStart(6)}ms]`, ...rest);

const adapter = new AcpAdapter({
  config: agentConfig,
  onStatus: (state) => log('status', state),
  onExit: (info) => log('exit', info),
});

try {
  log('capabilities', JSON.stringify(await adapter.start()));
  const { sessionId } = await adapter.newSession({ cwd });
  log('session', sessionId, JSON.stringify(adapter.capabilities));

  for await (const event of adapter.prompt(sessionId, { text: 'responda apenas: OK' })) {
    log('event', JSON.stringify(event));
  }

  let deltas = 0;
  for await (const event of adapter.prompt(sessionId, {
    text: 'Escreva os números de 1 a 500 por extenso, um por linha. Não use ferramentas.',
  })) {
    if (event.type === 'message_delta' || event.type === 'thought_delta') deltas += 1;
    if (deltas === 5) {
      log('cancel');
      await adapter.cancel(sessionId);
      deltas += 1;
    }
    if (event.type === 'turn_end' || event.type === 'error') log('event', JSON.stringify(event));
  }
} finally {
  await adapter.stop();
  log('stopped');
}

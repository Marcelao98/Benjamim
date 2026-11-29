// Phase 1 spike: talk ACP to a real agent from the CLI, no Benjamim packages involved.
// Usage: node scripts/spike.ts <agentId> [cwd]
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type SessionUpdate,
} from '@agentclientprotocol/sdk';

interface SpikeAgent {
  id: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

const [agentId, cwdArg] = process.argv.slice(2);
if (!agentId) {
  console.error('usage: node scripts/spike.ts <agentId> [cwd]');
  process.exit(2);
}
const configPath = existsSync('agents.json') ? 'agents.json' : 'agents.example.json';
const config = JSON.parse(readFileSync(configPath, 'utf8')) as { agents: SpikeAgent[] };
const agent = config.agents.find((a) => a.id === agentId);
if (!agent) {
  console.error(`agent "${agentId}" not found in ${configPath}`);
  process.exit(2);
}
const cwd = cwdArg ?? process.cwd();
const t0 = Date.now();
const log = (tag: string, ...rest: unknown[]) =>
  console.log(`[${String(Date.now() - t0).padStart(6)}ms] ${tag}`, ...rest);

log('spawn', agent.command, (agent.args ?? []).join(' '));
const child = spawn(agent.command, agent.args ?? [], {
  cwd,
  env: { ...process.env, ...agent.env },
  stdio: ['pipe', 'pipe', 'pipe'],
});
child.stderr.on('data', (chunk: Buffer) => {
  for (const line of chunk.toString().split('\n').filter(Boolean)) {
    console.error(`  \x1b[2mstderr| ${line.slice(0, 200)}\x1b[0m`);
  }
});
child.on('exit', (code, signal) => log('exit', { code, signal }));

const stream = ndJsonStream(
  Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
  Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
);

let textChars = 0;
const app = client({ name: 'benjamim-spike' })
  .onNotification('session/update', ({ params }) => printUpdate(params.update))
  .onRequest('session/request_permission', ({ params }) => {
    log(
      'permission_request',
      params.toolCall.title,
      params.options.map((o) => o.kind),
    );
    const reject = params.options.find((o) => o.kind.startsWith('reject'));
    return reject
      ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
      : { outcome: { outcome: 'cancelled' } };
  });

function printUpdate(update: SessionUpdate): void {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const text =
        update.content.type === 'text' ? update.content.text : `<${update.content.type}>`;
      textChars += text.length;
      log(update.sessionUpdate, JSON.stringify(text));
      return;
    }
    case 'tool_call':
      log('tool_call', update.toolCallId, update.kind, update.status, update.title);
      return;
    case 'tool_call_update':
      log('tool_call_update', update.toolCallId, update.status);
      return;
    case 'plan':
      log(
        'plan',
        update.entries.map((e) => `${e.status}: ${e.content}`),
      );
      return;
    default:
      log(update.sessionUpdate);
  }
}

const connection = app.connect(stream);
const acp = connection.agent;

async function main(): Promise<void> {
  const init = await acp.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: 'benjamim-spike', version: '0.0.0' },
  });
  log('initialize', JSON.stringify(init));

  const newSession = async () => acp.request('session/new', { cwd, mcpServers: [] });
  let session: Awaited<ReturnType<typeof newSession>>;
  try {
    session = await newSession();
  } catch (err) {
    const method = init.authMethods?.[0];
    if (!(err instanceof RequestError) || !method) throw err;
    log('session/new failed, authenticating with', method.id, err.message);
    await acp.request('authenticate', { methodId: method.id });
    session = await newSession();
  }
  log('session/new', session.sessionId, {
    modes: session.modes?.availableModes.map((m) => m.id),
    configOptions: session.configOptions?.map((o) => `${o.category ?? '-'}:${o.id}`),
  });
  const sessionId = session.sessionId;

  log('prompt #1', 'responda apenas: OK');
  textChars = 0;
  const r1 = await acp.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text: 'responda apenas: OK' }],
  });
  log('turn_end #1', r1.stopReason);

  log('prompt #2 (cancel after first output or 15s)');
  textChars = 0;
  const p2 = acp.request('session/prompt', {
    sessionId,
    prompt: [
      {
        type: 'text',
        text: 'Escreva os números de 1 a 500 por extenso, um por linha. Não use ferramentas.',
      },
    ],
  });
  const started = Date.now();
  while (textChars < 20 && Date.now() - started < 15_000) {
    await new Promise((r) => setTimeout(r, 100));
  }
  log('session/cancel');
  await acp.notify('session/cancel', { sessionId });
  const r2 = await p2;
  log('turn_end #2', r2.stopReason);
}

main()
  .catch((err: unknown) => {
    log(
      'ERROR',
      err instanceof RequestError ? { code: err.code, message: err.message, data: err.data } : err,
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    connection.close();
    child.stdin.end();
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    await new Promise((r) => child.once('exit', r));
    clearTimeout(timer);
    log('done');
  });

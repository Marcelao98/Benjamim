import { parseArgs } from 'node:util';
import { ConfigError, loadConfig } from './config.js';
import { runDoctor } from './doctor.js';
import { createGateway } from './gateway.js';
import { createLogger } from './logger.js';

const USAGE = `usage:
  benjamim dev    [--config agents.json] [--port 7777] [--ui <dir>]   start the local gateway
  benjamim doctor [--config agents.json] [--no-initialize]            check the environment`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      port: { type: 'string' },
      ui: { type: 'string' },
      'no-initialize': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(USAGE);
    return command ? 0 : 2;
  }
  const { path, config } = await loadConfig(values.config);

  if (command === 'doctor') {
    console.log(`config: ${path}`);
    const icons = { ok: '\x1b[32m✔\x1b[0m', warn: '\x1b[33m!\x1b[0m', fail: '\x1b[31m✘\x1b[0m' };
    const healthy = await runDoctor(
      config,
      (c) => console.log(`${icons[c.level]} ${c.name.padEnd(16)} ${c.detail}`),
      { initialize: !values['no-initialize'] },
    );
    return healthy ? 0 : 1;
  }

  if (command === 'dev') {
    const logger = createLogger();
    const gateway = await createGateway({
      config,
      logger,
      ...(values.port ? { port: Number(values.port) } : {}),
      ...(values.ui ? { uiDir: values.ui } : {}),
    });
    const where = values.ui ? `${gateway.url}/#token=${gateway.token}` : `${gateway.url}/ws`;
    process.stderr.write(
      `\n  Benjamim gateway on ${gateway.url}  (config: ${path})\n` +
        `  open: ${where}\n  token: ${gateway.token}\n\n`,
    );
    let stopping = false;
    const shutdown = (signal: string) => {
      if (stopping) return;
      stopping = true;
      logger.info({ signal }, 'shutting down');
      const force = setTimeout(() => process.exit(1), 10_000);
      force.unref();
      void gateway.close().then(() => process.exit(0));
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGHUP', () => shutdown('SIGHUP'));
    return new Promise(() => undefined);
  }

  console.error(`unknown command "${command}"\n${USAGE}`);
  return 2;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  },
);

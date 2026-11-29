import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { AcpAdapter } from '@benjamim/adapter-acp';
import type { AgentConfig, BenjamimConfig } from '@benjamim/core';
import { buildAgentEnv } from './env.js';

const run = promisify(execFile);

export type CheckLevel = 'ok' | 'warn' | 'fail';
export interface Check {
  level: CheckLevel;
  name: string;
  detail: string;
}

export function which(command: string, path = process.env.PATH ?? ''): string | null {
  const candidates = isAbsolute(command)
    ? [command]
    : path.split(delimiter).map((dir) => join(dir, command));
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

async function output(command: string, args: string[]): Promise<string> {
  const { stdout, stderr } = await run(command, args, { timeout: 20_000 });
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colour codes
  return `${stdout}${stderr}`.replace(/\x1b\[[0-9;]*m/g, '').trim();
}

/** Known CLIs behind the configured agents, checked with `--version`. */
const KNOWN_CLIS: Record<string, string> = {
  opencode: 'opencode',
  codex: 'codex',
  claude: 'claude',
};

export async function runDoctor(
  config: BenjamimConfig,
  report: (check: Check) => void,
  options: { initialize?: boolean } = {},
): Promise<boolean> {
  let healthy = true;
  const emit = (check: Check) => {
    if (check.level === 'fail') healthy = false;
    report(check);
  };

  const major = Number(process.versions.node.split('.')[0]);
  emit({
    level: major >= 22 ? 'ok' : 'fail',
    name: 'node',
    detail: `v${process.versions.node}${major >= 22 ? '' : ' (need >= 22)'}`,
  });

  for (const [id, cli] of Object.entries(KNOWN_CLIS)) {
    if (!config.agents.some((a) => a.id === id)) continue;
    const path = which(cli);
    if (!path) {
      emit({
        level: 'warn',
        name: `${cli} CLI`,
        detail: 'not found on PATH (the ACP adapter may still need it for login)',
      });
      continue;
    }
    const version = await output(path, ['--version']).catch((e: Error) => `error: ${e.message}`);
    emit({ level: 'ok', name: `${cli} CLI`, detail: `${version.split('\n')[0]} (${path})` });
  }

  if (config.agents.some((a) => a.id === 'opencode') && which('opencode')) {
    const auth = await output('opencode', ['auth', 'list']).catch(() => '');
    const count = Number(/(\d+)\s+credentials?/.exec(auth)?.[1] ?? Number.NaN);
    emit(
      count > 0
        ? { level: 'ok', name: 'opencode login', detail: `${count} credential(s)` }
        : {
            level: 'warn',
            name: 'opencode login',
            detail: 'no credentials: only free models work; run `opencode auth login` for others',
          },
    );
  }

  for (const agent of config.agents) {
    if (agent.enabled === false) {
      emit({ level: 'ok', name: `agent ${agent.id}`, detail: 'disabled' });
      continue;
    }
    if (!which(agent.command)) {
      emit({
        level: 'fail',
        name: `agent ${agent.id}`,
        detail: `command "${agent.command}" not found on PATH`,
      });
      continue;
    }
    if (agent.args?.some((a) => a.startsWith('@zed-industries/'))) {
      emit({
        level: 'warn',
        name: `agent ${agent.id}`,
        detail: '@zed-industries/* ACP adapters are deprecated; use @agentclientprotocol/*',
      });
    }
    if (options.initialize !== false) emit(await initializeCheck(agent, config));
  }
  return healthy;
}

async function initializeCheck(agent: AgentConfig, config: BenjamimConfig): Promise<Check> {
  const adapter = new AcpAdapter({
    config: agent,
    env: buildAgentEnv(process.env, config.server.envAllowlist, agent.env),
    initializeTimeoutMs: 120_000,
  });
  const started = Date.now();
  try {
    const caps = await adapter.start();
    const info = adapter.agentInfo;
    const auth = caps.authMethods?.length
      ? `, auth: ${caps.authMethods.map((m) => m.id).join('/')}`
      : '';
    return {
      level: 'ok',
      name: `agent ${agent.id}`,
      detail: `initialize ok in ${Date.now() - started} ms — ${info ? `${info.name} ${info.version}` : 'unknown agent'}${auth}`,
    };
  } catch (err) {
    return {
      level: 'fail',
      name: `agent ${agent.id}`,
      detail: `initialize failed: ${(err as Error).message}`,
    };
  } finally {
    await adapter.stop();
  }
}

import { AcpAdapter } from '@benjamim/adapter-acp';
import type { AgentConfig, AgentInfo, AgentState } from '@benjamim/core';
import { buildAgentEnv } from './env.js';
import { BenjamimError } from './errors.js';
import type { Logger } from './logger.js';

interface AgentHandle {
  config: AgentConfig;
  adapter: AcpAdapter | null;
  starting: Promise<AcpAdapter> | null;
  state: AgentState;
  /** Incremented on every successful (re)start; sessions compare it to know when to reload. */
  generation: number;
  crashes: number;
  startedAt: number;
  restartTimer: NodeJS.Timeout | null;
}

export interface AgentRegistryOptions {
  agents: AgentConfig[];
  logger: Logger;
  envAllowlist?: string[];
  env?: NodeJS.ProcessEnv;
  onStatus?: (agentId: string, state: AgentState) => void;
  initializeTimeoutMs?: number;
  /** Delays before restart attempts 1..n; its length is the max restarts (spec: 3). */
  restartBackoffMs?: number[];
  /** A process that ran this long before crashing resets the crash counter. */
  stableAfterMs?: number;
}

/**
 * AgentRegistry + ProcessSupervisor: knows the configured agents, starts them
 * lazily, restarts crashed ones with backoff, and stops them all on shutdown.
 */
export class AgentRegistry {
  private readonly handles = new Map<string, AgentHandle>();
  private shuttingDown = false;

  constructor(private readonly options: AgentRegistryOptions) {
    for (const config of options.agents) {
      if (config.enabled === false) continue;
      this.handles.set(config.id, {
        config,
        adapter: null,
        starting: null,
        state: 'stopped',
        generation: 0,
        crashes: 0,
        startedAt: 0,
        restartTimer: null,
      });
    }
  }

  has(agentId: string): boolean {
    return this.handles.has(agentId);
  }

  list(): AgentInfo[] {
    return [...this.handles.values()].map((h) => {
      const info: AgentInfo = { id: h.config.id, label: h.config.label, status: h.state };
      const caps = h.adapter?.capabilities;
      if (caps) info.capabilities = caps;
      return info;
    });
  }

  label(agentId: string): string {
    return this.handles.get(agentId)?.config.label ?? agentId;
  }

  /** Returns a running adapter, starting the process on first use. */
  async get(agentId: string): Promise<{ adapter: AcpAdapter; generation: number }> {
    const handle = this.handles.get(agentId);
    if (!handle) throw new BenjamimError('unknown_agent', `agent "${agentId}" is not configured`);
    if (this.shuttingDown) throw new BenjamimError('shutting_down', 'server is shutting down');
    if (handle.adapter && handle.state !== 'crashed' && handle.state !== 'stopped') {
      return { adapter: handle.adapter, generation: handle.generation };
    }
    const adapter = await this.start(handle);
    return { adapter, generation: handle.generation };
  }

  private start(handle: AgentHandle): Promise<AcpAdapter> {
    if (handle.starting) return handle.starting;
    if (handle.restartTimer) {
      clearTimeout(handle.restartTimer);
      handle.restartTimer = null;
    }
    const { config } = handle;
    const log = this.options.logger.child({ agentId: config.id });
    const adapter: AcpAdapter = new AcpAdapter({
      config,
      env: buildAgentEnv(this.options.env ?? process.env, this.options.envAllowlist, config.env),
      ...(this.options.initializeTimeoutMs
        ? { initializeTimeoutMs: this.options.initializeTimeoutMs }
        : {}),
      clientInfo: { name: 'benjamim', version: '0.1.0' },
      onStderr: (line) => log.debug({ stream: 'stderr' }, line),
      onStatus: (state) => {
        if (handle.adapter === adapter || state === 'starting') this.setState(handle, state);
      },
      onExit: ({ code, signal, expected }) => {
        log.info({ code, signal, expected }, 'agent process exited');
        if (!expected && handle.adapter === adapter) this.scheduleRestart(handle);
      },
    });
    log.info({ command: config.command, args: config.args ?? [] }, 'starting agent');
    handle.starting = adapter
      .start()
      .then(() => {
        handle.adapter = adapter;
        handle.generation += 1;
        handle.startedAt = Date.now();
        this.setState(handle, 'ready');
        log.info({ pid: adapter.pid, capabilities: adapter.capabilities }, 'agent ready');
        return adapter;
      })
      .catch((err: unknown) => {
        log.error({ err }, 'agent failed to start');
        this.setState(handle, 'crashed');
        throw err;
      })
      .finally(() => {
        handle.starting = null;
      });
    return handle.starting;
  }

  private scheduleRestart(handle: AgentHandle): void {
    const log = this.options.logger.child({ agentId: handle.config.id });
    if (Date.now() - handle.startedAt > (this.options.stableAfterMs ?? 30_000)) handle.crashes = 0;
    const backoff = this.options.restartBackoffMs ?? [500, 1000, 2000];
    const delay = backoff[handle.crashes];
    handle.crashes += 1;
    this.setState(handle, 'crashed');
    if (this.shuttingDown || delay === undefined) {
      log.error({ crashes: handle.crashes }, 'agent crashed; not restarting (limit reached)');
      return;
    }
    log.warn({ attempt: handle.crashes, delayMs: delay }, 'agent crashed; restarting');
    handle.restartTimer = setTimeout(() => {
      handle.restartTimer = null;
      this.start(handle).catch(() => {
        if (handle.state === 'crashed') this.scheduleRestart(handle);
      });
    }, delay);
  }

  private setState(handle: AgentHandle, state: AgentState): void {
    if (handle.state === state) return;
    handle.state = state;
    this.options.onStatus?.(handle.config.id, state);
  }

  /** Stops every agent process; safe to call more than once. */
  async stopAll(): Promise<void> {
    this.shuttingDown = true;
    await Promise.all(
      [...this.handles.values()].map(async (handle) => {
        if (handle.restartTimer) clearTimeout(handle.restartTimer);
        const adapter = handle.adapter ?? (await handle.starting?.catch(() => null)) ?? null;
        await adapter?.stop();
        handle.adapter = null;
      }),
    );
  }

  /** PIDs of running agent processes (for diagnostics and tests). */
  pids(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, h] of this.handles) if (h.adapter?.pid) out[id] = h.adapter.pid;
    return out;
  }
}

import type { ChatState, PromptInput, SwitchStrategy } from '@benjamim/core';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { BenjamimClient, type BenjamimClientOptions } from './client.js';
import { type BenjamimState, BenjamimStore } from './store.js';

export interface BenjamimApi {
  client: BenjamimClient;
  store: BenjamimStore;
  refreshAgents(): Promise<void>;
  refreshSessions(): Promise<void>;
  createSession(opts: {
    agentId: string;
    cwd: string;
    mode?: string;
    model?: string;
  }): Promise<string>;
  openSession(sessionId: string): Promise<void>;
  closeSession(sessionId: string): void;
  sendPrompt(sessionId: string, input: PromptInput): void;
  cancel(sessionId: string): void;
  respondPermission(requestId: string, optionId: string): void;
  switchAgent(sessionId: string, toAgentId: string, strategy: SwitchStrategy): void;
}

const BenjamimContext = createContext<BenjamimApi | null>(null);

export function createBenjamim(options: BenjamimClientOptions): BenjamimApi {
  const client = new BenjamimClient(options);
  const store = new BenjamimStore();
  const opened = new Set<string>();
  client.onState((state, reason) => store.dispatch({ type: 'connection', state, reason }));
  client.onMessage((message) => store.dispatch({ type: 'server', message }));
  // After every (re)connect: refresh agents and re-open sessions so streams resume from history.
  client.onState((state) => {
    if (state !== 'open') return;
    void client.request({ type: 'agents.list' }).catch(() => undefined);
    for (const sessionId of opened) {
      void client
        .request({ type: 'session.open', sessionId })
        .catch(() => opened.delete(sessionId));
    }
  });

  return {
    client,
    store,
    refreshAgents: async () => {
      await client.request({ type: 'agents.list' });
    },
    refreshSessions: async () => {
      await client.request({ type: 'session.list' });
    },
    createSession: async (opts) => {
      const reply = await client.request({ type: 'session.create', ...opts });
      if (reply.type !== 'session.created') throw new Error(`unexpected reply ${reply.type}`);
      opened.add(reply.sessionId);
      return reply.sessionId;
    },
    openSession: async (sessionId) => {
      await client.request({ type: 'session.open', sessionId });
      opened.add(sessionId);
    },
    closeSession: (sessionId) => {
      opened.delete(sessionId);
      if (client.connectionState === 'open') client.send({ type: 'session.close', sessionId });
    },
    sendPrompt: (sessionId, input) => client.send({ type: 'prompt.send', sessionId, ...input }),
    cancel: (sessionId) => client.send({ type: 'prompt.cancel', sessionId }),
    respondPermission: (requestId, optionId) =>
      client.send({ type: 'permission.respond', requestId, optionId }),
    switchAgent: (sessionId, toAgentId, strategy) =>
      client.send({ type: 'session.switchAgent', sessionId, toAgentId, strategy }),
  };
}

export interface BenjamimProviderProps extends BenjamimClientOptions {
  children: ReactNode;
}

/** Owns one client connection for its subtree. */
export function BenjamimProvider({ children, serverUrl, token, ...rest }: BenjamimProviderProps) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: reconnect only when the address or token changes
  const api = useMemo(() => createBenjamim({ serverUrl, token, ...rest }), [serverUrl, token]);
  useEffect(() => {
    api.client.connect();
    return () => api.client.close();
  }, [api]);
  return <BenjamimContext.Provider value={api}>{children}</BenjamimContext.Provider>;
}

export function useBenjamim(): BenjamimApi {
  const api = useContext(BenjamimContext);
  if (!api) throw new Error('useBenjamim must be used inside <BenjamimProvider>');
  return api;
}

/** Subscribes to a slice; re-renders only when the selected value changes identity. */
export function useBenjamimState<T>(selector: (state: BenjamimState) => T): T {
  const { store } = useBenjamim();
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}

export const useAgents = () => useBenjamimState((s) => s.agents);
export const useConnection = () => useBenjamimState((s) => s.connection);
export const useSession = (sessionId: string | null): ChatState | null =>
  useBenjamimState((s) => (sessionId ? (s.sessions[sessionId] ?? null) : null));
export const usePermissions = (sessionId: string | null) =>
  useSession(sessionId)?.permissions ?? EMPTY;
const EMPTY: never[] = [];

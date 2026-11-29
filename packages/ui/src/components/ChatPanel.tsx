import type { AgentEvent, SwitchStrategy } from '@benjamim/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BenjamimProvider,
  useAgents,
  useBenjamim,
  useBenjamimState,
  useConnection,
  useSession,
} from '../context.js';
import styles from '../ui.module.css';
import { AgentSwitcher } from './AgentSwitcher.js';
import { Composer, type ComposerHandle } from './Composer.js';
import { MessageList } from './MessageList.js';
import { PermissionPrompt } from './PermissionPrompt.js';
import { PlanView } from './PlanView.js';
import { StatusBadge } from './StatusBadge.js';

export interface ChatPanelProps {
  serverUrl: string;
  token: string;
  defaultAgentId?: string;
  /** Absolute working directory for new sessions. Asked in the panel when omitted. */
  cwd?: string;
  onEvent?: (event: AgentEvent) => void;
  className?: string;
}

/** Complete chat: connection, agent picker, transcript, permissions and composer. */
export function ChatPanel({ serverUrl, token, ...rest }: ChatPanelProps) {
  return (
    <BenjamimProvider serverUrl={serverUrl} token={token}>
      <ChatView storageKey={`benjamim:${serverUrl}`} {...rest} />
    </BenjamimProvider>
  );
}

export interface ChatViewProps extends Omit<ChatPanelProps, 'serverUrl' | 'token'> {
  /** localStorage key prefix used to remember the open session across reloads. */
  storageKey?: string;
}

const storage = {
  get: (key: string) => {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  set: (key: string, value: string | null) => {
    try {
      if (value === null) globalThis.localStorage?.removeItem(key);
      else globalThis.localStorage?.setItem(key, value);
    } catch {
      // storage unavailable (private mode): the panel still works, it just forgets
    }
  },
};

/** The panel body, for apps that provide their own `<BenjamimProvider>`. */
export function ChatView({
  defaultAgentId,
  cwd: cwdProp,
  onEvent,
  className,
  storageKey = 'benjamim',
}: ChatViewProps) {
  const api = useBenjamim();
  const connection = useConnection();
  const connectionError = useBenjamimState((s) => s.connectionError);
  const lastError = useBenjamimState((s) => s.lastError);
  const agents = useAgents();
  const [sessionId, setSessionIdState] = useState<string | null>(() =>
    storage.get(`${storageKey}:session`),
  );
  const [agentId, setAgentId] = useState<string | null>(defaultAgentId ?? null);
  const [cwd, setCwd] = useState(() => cwdProp ?? storage.get(`${storageKey}:cwd`) ?? '');
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  /** Target of a switch sent to the server and not yet confirmed by its marker. */
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const composer = useRef<ComposerHandle>(null);
  const session = useSession(sessionId);

  const setSessionId = useCallback(
    (id: string | null) => {
      setSessionIdState(id);
      storage.set(`${storageKey}:session`, id);
    },
    [storageKey],
  );

  // Reopen the remembered session once connected (also covers page reloads).
  useEffect(() => {
    if (connection !== 'open' || !sessionId || session) return;
    api.openSession(sessionId).catch(() => setSessionId(null));
  }, [api, connection, sessionId, session, setSessionId]);

  // Default agent: the session's, else the prop, else the first one.
  const currentAgentId = session?.agentId ?? agentId ?? agents[0]?.id ?? null;
  const currentAgent = agents.find((a) => a.id === currentAgentId);
  const label = useCallback((id: string) => agents.find((a) => a.id === id)?.label ?? id, [agents]);

  useEffect(() => {
    if (!onEvent) return;
    return api.client.onMessage((m) => {
      if (m.type === 'event') onEvent(m.event);
    });
  }, [api, onEvent]);

  const effectiveCwd = cwdProp ?? cwd.trim();

  const send = async (text: string) => {
    let id = sessionId;
    if (!id) {
      if (!currentAgentId || !effectiveCwd) return;
      setCreating(true);
      try {
        id = await api.createSession({ agentId: currentAgentId, cwd: effectiveCwd });
        setSessionId(id);
        if (!cwdProp) storage.set(`${storageKey}:cwd`, effectiveCwd);
      } catch {
        return; // the error is shown from the store
      } finally {
        setCreating(false);
      }
    }
    api.sendPrompt(id, { text });
  };

  const pickAgent = (id: string) => {
    if (session && session.items.length > 0 && id !== session.agentId) {
      setPendingSwitch(id);
      return;
    }
    if (session) setSessionId(null);
    setAgentId(id);
  };

  const confirmSwitch = (strategy: SwitchStrategy) => {
    if (!sessionId || !pendingSwitch) return;
    api.store.dispatch({ type: 'clearError' });
    api.switchAgent(sessionId, pendingSwitch, strategy);
    setSwitchingTo(pendingSwitch);
    setPendingSwitch(null);
  };

  // The switch is done when the session reports the new agent; a request error ends it too.
  useEffect(() => {
    if (!switchingTo) return;
    if (session?.agentId === switchingTo || lastError) {
      setSwitchingTo(null);
      composer.current?.focus();
    }
  }, [switchingTo, session?.agentId, lastError]);

  const busy = (session?.busy ?? false) || switchingTo !== null;
  const permission = session?.permissions[0];
  const needsCwd = !sessionId && !cwdProp;
  const canSend =
    connection === 'open' &&
    !creating &&
    !pendingSwitch &&
    !switchingTo &&
    (sessionId !== null || effectiveCwd !== '');

  return (
    <section className={[styles.root, className].filter(Boolean).join(' ')} aria-label="Agent chat">
      <header className={styles.header}>
        <AgentSwitcher
          agents={agents}
          value={currentAgentId}
          onChange={pickAgent}
          disabled={busy || connection !== 'open'}
        />
        {currentAgent && <StatusBadge state={currentAgent.status} />}
        <span className={styles.spacer} />
        {connection !== 'open' && (
          <StatusBadge
            state={connection === 'connecting' ? 'starting' : 'crashed'}
            label={
              connection === 'denied'
                ? 'Access denied'
                : connection === 'connecting'
                  ? 'Connecting'
                  : 'Offline'
            }
          />
        )}
        <button
          type="button"
          className={styles.ghost}
          onClick={() => {
            setSessionId(null);
            setPendingSwitch(null);
            composer.current?.focus();
          }}
          disabled={!sessionId}
        >
          New chat
        </button>
      </header>

      {connectionError && <div className={styles.banner}>{connectionError}</div>}
      {lastError && (
        <div className={styles.banner} role="alert">
          <span>
            <strong>{lastError.code}</strong>: {lastError.message}
          </span>
          <button
            type="button"
            className={styles.ghost}
            onClick={() => api.store.dispatch({ type: 'clearError' })}
          >
            Dismiss
          </button>
        </div>
      )}

      {switchingTo && (
        <div className={styles.banner} role="status">
          Switching to {label(switchingTo)}…
        </div>
      )}

      <MessageList
        items={session?.items ?? []}
        busy={busy || creating}
        agentLabel={label}
        empty={
          <div className={styles.empty}>
            <p>Start a conversation with {currentAgent?.label ?? 'an agent'}.</p>
            {needsCwd && (
              <label className={styles.cwd}>
                Working directory
                <input
                  value={cwd}
                  placeholder="/absolute/path/to/project"
                  spellCheck={false}
                  onChange={(e) => setCwd(e.target.value)}
                />
              </label>
            )}
          </div>
        }
      />

      {session?.plan && <PlanView entries={session.plan} />}

      {pendingSwitch && (
        <div className={styles.switchDialog} role="dialog" aria-label="Switch agent">
          <p>
            Switch this conversation to <strong>{label(pendingSwitch)}</strong>? It will only
            receive text, not {label(session?.agentId ?? '')}’s internal state (files read, commands
            run).
          </p>
          <div className={styles.permissionOptions}>
            <button type="button" onClick={() => confirmSwitch('replay')}>
              Replay recent turns
            </button>
            <button type="button" onClick={() => confirmSwitch('summary')}>
              Send a summary
            </button>
            <button type="button" onClick={() => confirmSwitch('fresh')}>
              Start fresh
            </button>
            <button type="button" className={styles.ghost} onClick={() => setPendingSwitch(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {permission && (
        <PermissionPrompt
          key={permission.requestId}
          permission={permission}
          onRespond={api.respondPermission}
        />
      )}

      <Composer
        ref={composer}
        onSend={(text) => void send(text)}
        {...(sessionId ? { onCancel: () => api.cancel(sessionId) } : {})}
        busy={busy}
        disabled={!canSend}
      />
    </section>
  );
}

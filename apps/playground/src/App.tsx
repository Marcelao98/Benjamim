import { ChatPanel } from '@benjamim/ui';
import { useState } from 'react';

const TOKEN_KEY = 'benjamim:token';

/** Token arrives as `#token=…` (never sent to the server), then lives in sessionStorage. */
function readToken(): string {
  const fromHash = new URLSearchParams(location.hash.slice(1)).get('token');
  if (fromHash) {
    sessionStorage.setItem(TOKEN_KEY, fromHash);
    history.replaceState(null, '', location.pathname + location.search);
    return fromHash;
  }
  return sessionStorage.getItem(TOKEN_KEY) ?? '';
}

/** Served by the gateway: same origin. Under `vite dev`: the default gateway port, or `?server=`. */
function serverUrl(): string {
  const param = new URLSearchParams(location.search).get('server');
  if (param) return param;
  return import.meta.env.DEV ? 'http://127.0.0.1:7777' : location.origin;
}

export function App() {
  const [token, setToken] = useState(readToken);
  const [draft, setDraft] = useState('');
  const url = serverUrl();

  if (!token) {
    return (
      <main className="pg-login">
        <h1>Benjamim</h1>
        <p>
          Paste the token printed by <code>benjamim dev</code>.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sessionStorage.setItem(TOKEN_KEY, draft.trim());
            setToken(draft.trim());
          }}
        >
          <input
            aria-label="Token"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            // biome-ignore lint/a11y/noAutofocus: single-field login form
            autoFocus
          />
          <button type="submit" disabled={!draft.trim()}>
            Connect
          </button>
        </form>
      </main>
    );
  }

  return (
    <main className="pg-main">
      <header className="pg-header">
        <strong>Benjamim</strong>
        <span className="pg-muted">{url}</span>
        <button
          type="button"
          onClick={() => {
            sessionStorage.removeItem(TOKEN_KEY);
            setToken('');
          }}
        >
          Disconnect
        </button>
      </header>
      <ChatPanel
        serverUrl={url}
        token={token}
        className="pg-chat"
        onEvent={(e) => console.debug('[benjamim]', e)}
      />
    </main>
  );
}

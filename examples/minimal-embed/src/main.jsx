import '@benjamim/ui/styles.css';
import { ChatPanel } from '@benjamim/ui';
import { createRoot } from 'react-dom/client';

// Open as: http://127.0.0.1:5173/#token=<token printed by `benjamim dev`>
const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';

createRoot(document.getElementById('root')).render(
  <div style={{ height: '100vh', padding: 16, boxSizing: 'border-box' }}>
    <ChatPanel serverUrl="http://127.0.0.1:7777" token={token} defaultAgentId="opencode" />
  </div>,
);

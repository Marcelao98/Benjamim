import type { ChatItem } from '@benjamim/core';
import { useEffect, useRef } from 'react';
import styles from '../ui.module.css';
import { Message } from './Message.js';

export interface MessageListProps {
  items: ChatItem[];
  busy?: boolean;
  agentLabel?: (agentId: string) => string;
  empty?: React.ReactNode;
}

export function MessageList({ items, busy, agentLabel, empty }: MessageListProps) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const last = items.at(-1);

  // Follow the stream only while the user is at the bottom.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the last item grows
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, last]);

  return (
    <div
      ref={ref}
      className={styles.messages}
      role="log"
      aria-live="polite"
      aria-busy={busy}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {items.length === 0 && empty}
      {items.map((item) => (
        <Message key={item.key} item={item} {...(agentLabel ? { agentLabel } : {})} />
      ))}
      {busy && (last?.type === 'user' || last === undefined) && (
        <div className={styles.typing} role="status" aria-label="Agent is working">
          <span />
          <span />
          <span />
        </div>
      )}
    </div>
  );
}

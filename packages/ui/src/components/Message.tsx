import type { ChatItem } from '@benjamim/core';
import { memo } from 'react';
import { Markdown } from '../markdown.js';
import styles from '../ui.module.css';
import { ToolCallCard } from './ToolCallCard.js';

export interface MessageProps {
  item: ChatItem;
  agentLabel?: (agentId: string) => string;
}

const STOPPED = {
  cancelled: 'Stopped',
  refusal: 'The agent stopped without finishing',
  max_tokens: 'Stopped: reply too long',
  max_turn_requests: 'Stopped: too many steps',
  end_turn: '',
};

const STRATEGY = {
  replay: 'recent turns replayed',
  summary: 'summary passed on',
  fresh: 'started fresh',
};

/** One transcript item. Memoized: streaming re-renders only the item that changed. */
export const Message = memo(function Message({ item, agentLabel = (id) => id }: MessageProps) {
  switch (item.type) {
    case 'user':
      return (
        <div className={styles.message} data-role="user">
          <p className={styles.userText}>{item.text}</p>
        </div>
      );
    case 'assistant':
      return (
        <div className={styles.message} data-role="assistant">
          <Markdown text={item.text} />
        </div>
      );
    case 'thought':
      return (
        <details className={styles.thought}>
          <summary>Thinking</summary>
          <p>{item.text}</p>
        </details>
      );
    case 'tool':
      return <ToolCallCard item={item} />;
    case 'agent_switched':
      return (
        <div className={styles.switchMarker} role="note">
          <strong>
            Switched from {agentLabel(item.from)} to {agentLabel(item.to)}
          </strong>{' '}
          ({STRATEGY[item.strategy]}). {agentLabel(item.to)} only knows the text passed to it, not{' '}
          {agentLabel(item.from)}’s internal state (files it read, commands it ran).
        </div>
      );
    case 'stopped':
      return (
        <p className={styles.stopped} role="note">
          {STOPPED[item.reason]}
        </p>
      );
    case 'error':
      return (
        <div className={styles.errorItem} role="alert">
          <strong>{item.code}</strong>: {item.message}
        </div>
      );
  }
});

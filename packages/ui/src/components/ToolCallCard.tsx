import type { ChatItem } from '@benjamim/core';
import { memo } from 'react';
import styles from '../ui.module.css';
import { DiffView } from './DiffView.js';

type ToolItem = Extract<ChatItem, { type: 'tool' }>;

const STATUS: Record<ToolItem['status'], string> = {
  pending: 'Pending',
  in_progress: 'Running',
  completed: 'Done',
  failed: 'Failed',
};

export const ToolCallCard = memo(function ToolCallCard({ item }: { item: ToolItem }) {
  const hasDiff = item.content.some((c) => c.type === 'diff');
  return (
    <details
      className={styles.tool}
      data-status={item.status}
      open={hasDiff || item.status === 'failed'}
    >
      <summary>
        <span className={styles.toolKind}>{item.kind ?? 'tool'}</span>
        <span className={styles.toolTitle}>{item.title}</span>
        <span className={styles.toolStatus} data-status={item.status}>
          {STATUS[item.status]}
        </span>
      </summary>
      <div className={styles.toolBody}>
        {item.locations?.length ? (
          <ul className={styles.locations}>
            {item.locations.map((l) => (
              <li key={l}>
                <code>{l}</code>
              </li>
            ))}
          </ul>
        ) : null}
        {item.content.map((c, i) => {
          const key = `${c.type}-${i}`;
          if (c.type === 'diff')
            return <DiffView key={key} path={c.path} oldText={c.oldText} newText={c.newText} />;
          if (c.type === 'terminal') return <p key={key}>Terminal {c.terminalId}</p>;
          return (
            <pre key={key} className={styles.toolText}>
              {c.text}
            </pre>
          );
        })}
        {item.rawInput !== undefined && (
          <details className={styles.rawInput}>
            <summary>Input</summary>
            <pre>{JSON.stringify(item.rawInput, null, 2)}</pre>
          </details>
        )}
      </div>
    </details>
  );
});

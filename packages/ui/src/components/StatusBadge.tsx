import type { AgentState } from '@benjamim/core';
import styles from '../ui.module.css';

const LABELS: Record<AgentState, string> = {
  starting: 'Starting',
  ready: 'Ready',
  busy: 'Working',
  crashed: 'Crashed',
  stopped: 'Idle',
};

export function StatusBadge({ state, label }: { state: AgentState; label?: string }) {
  return (
    <span className={styles.badge} data-state={state}>
      <span className={styles.dot} aria-hidden="true" />
      {label ?? LABELS[state]}
    </span>
  );
}

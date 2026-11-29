import type { AgentInfo } from '@benjamim/core';
import styles from '../ui.module.css';

export interface AgentSwitcherProps {
  agents: AgentInfo[];
  value: string | null;
  onChange: (agentId: string) => void;
  disabled?: boolean;
}

export function AgentSwitcher({ agents, value, onChange, disabled }: AgentSwitcherProps) {
  return (
    <label className={styles.switcher}>
      <span className={styles.visuallyHidden}>Agent</span>
      <select
        value={value ?? ''}
        disabled={disabled || agents.length === 0}
        onChange={(e) => onChange(e.target.value)}
      >
        {value === null && <option value="">Choose an agent…</option>}
        {agents.map((agent) => (
          <option key={agent.id} value={agent.id}>
            {agent.label}
            {agent.status === 'crashed' ? ' (crashed)' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

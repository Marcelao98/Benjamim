import styles from '../ui.module.css';

export function PlanView({ entries }: { entries: { text: string; status: string }[] }) {
  if (entries.length === 0) return null;
  return (
    <section className={styles.plan} aria-label="Plan">
      <ol>
        {entries.map((e, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: plan entries are positional
          <li key={i} data-status={e.status}>
            {e.text}
          </li>
        ))}
      </ol>
    </section>
  );
}

import { useMemo } from 'react';
import { diffLines } from '../diff.js';
import styles from '../ui.module.css';

export interface DiffViewProps {
  path: string;
  oldText?: string | undefined;
  newText: string;
}

export function DiffView({ path, oldText, newText }: DiffViewProps) {
  const rows = useMemo(() => diffLines(oldText ?? '', newText), [oldText, newText]);
  return (
    <figure className={styles.diff}>
      <figcaption>
        {oldText === undefined ? 'New file ' : ''}
        <code>{path}</code>
      </figcaption>
      <div className={styles.diffScroll}>
        <table>
          <tbody>
            {rows.map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
              <tr key={i}>
                <td className={styles.lineNo}>{row.left.number ?? ''}</td>
                <td className={styles.diffCell} data-type={row.left.type}>
                  {row.left.text}
                </td>
                <td className={styles.lineNo}>{row.right.number ?? ''}</td>
                <td className={styles.diffCell} data-type={row.right.type}>
                  {row.right.text}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

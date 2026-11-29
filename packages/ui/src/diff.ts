export interface DiffLine {
  type: 'same' | 'removed' | 'added' | 'empty';
  number: number | null;
  text: string;
}
export interface DiffRow {
  left: DiffLine;
  right: DiffLine;
}

const EMPTY: DiffLine = { type: 'empty', number: null, text: '' };
const MAX_CELLS = 4_000_000;

/** Side-by-side line diff (LCS). Huge inputs fall back to "all removed / all added". */
export function diffLines(oldText: string, newText: string): DiffRow[] {
  const a = oldText === '' ? [] : oldText.split('\n');
  const b = newText === '' ? [] : newText.split('\n');
  const ops: { type: 'same' | 'removed' | 'added'; text: string }[] = [];

  if (a.length * b.length > MAX_CELLS) {
    for (const text of a) ops.push({ type: 'removed', text });
    for (const text of b) ops.push({ type: 'added', text });
  } else {
    const width = b.length + 1;
    const lcs = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        lcs[i * width + j] =
          a[i] === b[j]
            ? (lcs[(i + 1) * width + j + 1] ?? 0) + 1
            : Math.max(lcs[(i + 1) * width + j] ?? 0, lcs[i * width + j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        ops.push({ type: 'same', text: a[i] ?? '' });
        i += 1;
        j += 1;
      } else if (
        j < b.length &&
        (i >= a.length || (lcs[i * width + j + 1] ?? 0) >= (lcs[(i + 1) * width + j] ?? 0))
      ) {
        ops.push({ type: 'added', text: b[j] ?? '' });
        j += 1;
      } else {
        ops.push({ type: 'removed', text: a[i] ?? '' });
        i += 1;
      }
    }
  }

  // Pair consecutive removed/added runs on the same rows.
  const rows: DiffRow[] = [];
  let left = 0;
  let right = 0;
  let k = 0;
  while (k < ops.length) {
    const op = ops[k];
    if (op?.type === 'same') {
      left += 1;
      right += 1;
      rows.push({
        left: { type: 'same', number: left, text: op.text },
        right: { type: 'same', number: right, text: op.text },
      });
      k += 1;
      continue;
    }
    const removed: string[] = [];
    const added: string[] = [];
    while (k < ops.length && ops[k]?.type !== 'same') {
      const o = ops[k++];
      if (o?.type === 'removed') removed.push(o.text);
      else if (o) added.push(o.text);
    }
    for (let n = 0; n < Math.max(removed.length, added.length); n += 1) {
      const r = removed[n];
      const ad = added[n];
      rows.push({
        left: r === undefined ? EMPTY : { type: 'removed', number: ++left, text: r },
        right: ad === undefined ? EMPTY : { type: 'added', number: ++right, text: ad },
      });
    }
  }
  return rows;
}

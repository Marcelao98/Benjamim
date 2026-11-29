import { appendFile, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type HistoryItem,
  historyItemSchema,
  type SessionSummary,
  sessionSummarySchema,
} from '@benjamim/core';
import { z } from 'zod';

export const sessionMetaSchema = sessionSummarySchema.extend({
  /** Session id inside the current agent; changes on agent switch or restart. */
  agentSessionId: z.string().nullable(),
});
export type SessionMeta = z.infer<typeof sessionMetaSchema>;

const ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Transcript store: one `<id>.jsonl` (append-only HistoryItems) and one
 * `<id>.meta.json` per session. Writes are buffered briefly so token-by-token
 * deltas do not cost one syscall each.
 */
export class HistoryStore {
  private readonly buffers = new Map<string, string[]>();
  private readonly writing = new Map<string, Promise<void>>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    readonly dir: string,
    private readonly onError: (err: unknown, sessionId: string) => void = () => undefined,
    private readonly flushDelayMs = 50,
  ) {}

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
  }

  private path(sessionId: string, ext: string): string {
    if (!ID.test(sessionId)) throw new Error(`invalid session id "${sessionId}"`);
    return join(this.dir, `${sessionId}${ext}`);
  }

  append(sessionId: string, item: HistoryItem): void {
    this.path(sessionId, '.jsonl');
    const buffer = this.buffers.get(sessionId) ?? [];
    buffer.push(JSON.stringify(item));
    this.buffers.set(sessionId, buffer);
    this.timer ??= setTimeout(() => void this.flush(), this.flushDelayMs);
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const pending = [...this.buffers.entries()];
    this.buffers.clear();
    await Promise.all(
      pending.map(([sessionId, lines]) =>
        this.chain(sessionId, () =>
          appendFile(this.path(sessionId, '.jsonl'), `${lines.join('\n')}\n`, { mode: 0o600 }),
        ).catch((err: unknown) => this.onError(err, sessionId)),
      ),
    );
  }

  /** Serializes writes per session file. */
  private chain(sessionId: string, op: () => Promise<void>): Promise<void> {
    const next = (this.writing.get(sessionId) ?? Promise.resolve()).then(op, op);
    this.writing.set(sessionId, next);
    return next;
  }

  async read(sessionId: string): Promise<HistoryItem[]> {
    await this.flush();
    let raw: string;
    try {
      raw = await readFile(this.path(sessionId, '.jsonl'), 'utf8');
    } catch {
      return [];
    }
    const items: HistoryItem[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = historyItemSchema.safeParse(JSON.parse(line));
        if (parsed.success) items.push(parsed.data);
      } catch {
        // A torn last line (crash mid-write) is skipped, not fatal.
      }
    }
    return items;
  }

  async writeMeta(meta: SessionMeta): Promise<void> {
    const target = this.path(meta.sessionId, '.meta.json');
    await this.chain(`${meta.sessionId}.meta`, async () => {
      await writeFile(`${target}.tmp`, JSON.stringify(meta, null, 2), { mode: 0o600 });
      await rename(`${target}.tmp`, target);
    });
  }

  async readMeta(sessionId: string): Promise<SessionMeta | null> {
    try {
      const parsed = sessionMetaSchema.safeParse(
        JSON.parse(await readFile(this.path(sessionId, '.meta.json'), 'utf8')),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async list(): Promise<SessionSummary[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const metas = await Promise.all(
      names
        .filter((n) => n.endsWith('.meta.json'))
        .map((n) => this.readMeta(n.slice(0, -'.meta.json'.length))),
    );
    return metas
      .filter((m): m is SessionMeta => m !== null)
      .map(({ agentSessionId: _, ...summary }) => summary)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
}

import type { PermissionOption } from '@benjamim/core';
import { BenjamimError } from './errors.js';

interface Pending {
  sessionId: string;
  options: PermissionOption[];
  respond: (optionId: string) => void;
  timer: NodeJS.Timeout;
}

/**
 * Holds permission requests until the UI answers. Unanswered requests expire as
 * `cancelled`; there is no auto-approve (spec §10).
 */
export class PermissionBroker {
  private readonly pending = new Map<string, Pending>();
  private orphanTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly options: {
      timeoutMs: number;
      onResolved: (sessionId: string, requestId: string, optionId: string) => void;
    },
  ) {}

  get size(): number {
    return this.pending.size;
  }

  add(request: {
    requestId: string;
    sessionId: string;
    options: PermissionOption[];
    respond: (optionId: string) => void;
  }): void {
    const timer = setTimeout(
      () => this.resolve(request.requestId, 'cancelled'),
      this.options.timeoutMs,
    );
    timer.unref();
    this.pending.set(request.requestId, { ...request, timer });
  }

  respond(requestId: string, optionId: string): void {
    const pending = this.pending.get(requestId);
    if (!pending)
      throw new BenjamimError('unknown_request', `no pending permission request ${requestId}`);
    if (optionId !== 'cancelled' && !pending.options.some((o) => o.optionId === optionId)) {
      throw new BenjamimError(
        'invalid_option',
        `option "${optionId}" was not offered by the agent`,
      );
    }
    this.resolve(requestId, optionId);
  }

  private resolve(requestId: string, optionId: string): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(requestId);
    pending.respond(optionId);
    this.options.onResolved(pending.sessionId, requestId, optionId);
  }

  /** Forget requests of a finished turn (the adapter already cancelled them). */
  dropSession(sessionId: string): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.sessionId !== sessionId) continue;
      clearTimeout(pending.timer);
      this.pending.delete(requestId);
    }
  }

  cancelAll(): void {
    for (const requestId of [...this.pending.keys()]) this.resolve(requestId, 'cancelled');
  }

  /**
   * Called with the number of connected clients. When the UI is gone for
   * `graceMs` (longer than a page reload), pending requests are cancelled.
   */
  clientsChanged(count: number, graceMs: number): void {
    if (count > 0) {
      if (this.orphanTimer) clearTimeout(this.orphanTimer);
      this.orphanTimer = null;
      return;
    }
    this.orphanTimer ??= setTimeout(() => {
      this.orphanTimer = null;
      this.cancelAll();
    }, graceMs);
    this.orphanTimer.unref();
  }
}

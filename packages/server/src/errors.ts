/** An error with a stable code that is safe to send to the client. */
export class BenjamimError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'BenjamimError';
  }
}

export function errorCode(err: unknown): string {
  return typeof (err as { code?: unknown })?.code === 'string'
    ? (err as { code: string }).code
    : 'internal_error';
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

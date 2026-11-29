import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const generateToken = (): string => randomBytes(24).toString('base64url');

export function tokensEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:*',
  'http://127.0.0.1:*',
  'http://[::1]:*',
];

/** Patterns are exact origins where `*` matches any run of characters except "/" (e.g. a port). */
export function originAllowed(origin: string | undefined, patterns: string[]): boolean {
  // Non-browser clients (scripts, CLIs) send no Origin; they still need the token.
  if (origin === undefined) return true;
  return patterns.some((pattern) => {
    const regex = new RegExp(
      `^${pattern
        .split('*')
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*')}$`,
    );
    return regex.test(origin);
  });
}

/** DNS-rebinding guard: only loopback names may address the gateway. */
export function hostAllowed(host: string | undefined, port: number): boolean {
  if (!host) return false;
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host.toLowerCase());
}

/** Token bucket: `rate` messages per second, bursts up to `burst`. */
export class RateLimiter {
  private tokens: number;
  private last = Date.now();

  constructor(
    private readonly rate: number,
    private readonly burst: number,
  ) {
    this.tokens = burst;
  }

  take(): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/** Counts failed logins in a sliding window; locks `hello` out when exceeded. */
export class FailureWindow {
  private failures: number[] = [];

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  record(): void {
    this.failures.push(Date.now());
  }

  locked(): boolean {
    const cutoff = Date.now() - this.windowMs;
    this.failures = this.failures.filter((t) => t > cutoff);
    return this.failures.length >= this.max;
  }
}

import pino, { type Logger } from 'pino';

export type { Logger };

/** Paths that must never reach a log line (spec §10). */
export const REDACT_PATHS = [
  'token',
  '*.token',
  'env',
  '*.env',
  'headers.authorization',
  'req.headers.authorization',
  'apiKey',
  '*.apiKey',
];

export function createLogger(
  options: { level?: string; destination?: pino.DestinationStream } = {},
): Logger {
  return pino(
    {
      name: 'benjamim',
      level: options.level ?? process.env.BENJAMIM_LOG_LEVEL ?? 'info',
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    },
    options.destination,
  );
}

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { type BenjamimConfig, benjamimConfigSchema } from '@benjamim/core';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

export const benjamimHome = (): string => process.env.BENJAMIM_HOME ?? join(homedir(), '.benjamim');

/** `--config`, else `./agents.json`, else `~/.benjamim/agents.json`. */
export function resolveConfigPath(explicit?: string): string {
  if (explicit) return resolve(explicit);
  const local = resolve('agents.json');
  if (existsSync(local)) return local;
  const home = join(benjamimHome(), 'agents.json');
  if (existsSync(home)) return home;
  throw new ConfigError(
    'no agents.json found (tried ./agents.json and ~/.benjamim/agents.json); copy agents.example.json or pass --config',
  );
}

export async function loadConfig(
  explicit?: string,
): Promise<{ path: string; config: BenjamimConfig }> {
  const path = resolveConfigPath(explicit);
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    throw new ConfigError(`cannot read ${path}: ${(err as Error).message}`);
  }
  const result = benjamimConfigSchema.safeParse(json);
  if (!result.success) {
    const issues = result.error.issues.map(
      (i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`,
    );
    throw new ConfigError(`invalid config ${path}:\n${issues.join('\n')}`);
  }
  return { path, config: result.data };
}

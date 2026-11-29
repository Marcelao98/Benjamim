/**
 * Variables an agent process inherits from the gateway. Everything else is
 * dropped; agents get extra variables only through `envAllowlist` or their own
 * `env` block in agents.json.
 */
export const DEFAULT_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TZ',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'XDG_RUNTIME_DIR',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
];

export function buildAgentEnv(
  source: NodeJS.ProcessEnv,
  extraAllowlist: string[] = [],
  agentEnv: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...DEFAULT_ENV_ALLOWLIST, ...extraAllowlist]) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...agentEnv };
}

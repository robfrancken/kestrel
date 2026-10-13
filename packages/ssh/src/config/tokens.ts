import path from 'node:path';

import { suiteError } from '@suite/contracts';

export interface TokenValues {
  homeDir: string;
  localUser: string;
  /** Remote host name (HostName after resolution). */
  host?: string;
  /** Remote user. */
  user?: string;
  port?: number;
  /** The alias as given, before HostName. */
  alias?: string;
}

const TOKENS: Record<string, (values: TokenValues) => string | undefined> = {
  '%': () => '%',
  d: (values) => values.homeDir,
  u: (values) => values.localUser,
  h: (values) => values.host,
  r: (values) => values.user,
  p: (values) => (values.port === undefined ? undefined : String(values.port)),
  n: (values) => values.alias,
};

/** Expands `%d`, `%u`, `%h`, `%r`, `%p`, `%n` and `%%` (ssh_config(5) TOKENS). */
export function expandTokens(text: string, values: TokenValues): string {
  return text.replace(/%(.)/g, (whole, token: string) => {
    const value = TOKENS[token]?.(values);
    if (value === undefined)
      throw suiteError('SSH_CONFIG_ERROR', `Unsupported token ${whole} in ssh config: ${text}`);
    return value;
  });
}

/** Expands a leading `~` (or `~/`) to the home directory. */
export function expandTilde(text: string, homeDir: string): string {
  if (text === '~') return homeDir;
  if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(homeDir, text.slice(2));
  return text;
}

/** A file path from ssh config or a hop: `~` and tokens expanded, relative paths taken from the home directory. */
export function expandPath(text: string, values: TokenValues): string {
  const expanded = expandTokens(expandTilde(text, values.homeDir), values);
  return path.isAbsolute(expanded) ? expanded : path.join(values.homeDir, expanded);
}

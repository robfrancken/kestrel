import { suiteError, type EgressProtocol } from '@suite/contracts';

// Local sites design §4.8 and WP 5.20 PR 7 (sync's git target): the host and port `git fetch` or `git push` reaches,
// read from the remote's URL (after git's insteadOf rewriting), so the Network ledger lists it. A local remote (a path,
// file://) reaches no network. Only host and port are kept: a user name or token in the URL never leaves this
// function.

export interface RemoteEndpoint {
  host: string;
  port: number;
  protocol: EgressProtocol;
}

const SCHEMES: Readonly<Record<string, { port: number; protocol: EgressProtocol }>> = {
  'https:': { port: 443, protocol: 'https' },
  'http:': { port: 80, protocol: 'tcp' },
  'ssh:': { port: 22, protocol: 'ssh' },
  'git+ssh:': { port: 22, protocol: 'ssh' },
  'ssh+git:': { port: 22, protocol: 'ssh' },
  'git:': { port: 9418, protocol: 'tcp' },
};

const unbracket = (host: string): string => host.replace(/^\[(.*)\]$/, '$1').toLowerCase();

/** The remote's network endpoint; null for a local remote; INVALID_INPUT for a transport this doesn't know. */
export function remoteEndpoint(url: string): RemoteEndpoint | null {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (scheme === 'file') return null;
    const known = SCHEMES[`${scheme}:`];
    if (!known) throw suiteError('INVALID_INPUT', `git remotes over ${scheme}:// aren't supported here`);
    const parsed = new URL(url);
    return {
      host: unbracket(parsed.hostname),
      port: parsed.port === '' ? known.port : Number(parsed.port),
      protocol: known.protocol,
    };
  }
  // git's remote helpers (`ext::…`, `fd::…`) run programs or use descriptors: never followed.
  if (/^[A-Za-z0-9+.-]+::/.test(url))
    throw suiteError('INVALID_INPUT', 'git remote helpers aren’t supported here');
  // scp-style `[user@]host:path`, where host has no slash and isn't a Windows drive letter.
  const scp = /^(?:[^@/]+@)?(\[[^\]]+\]|[^:/\\[\]]{2,}):(?!\/\/)/.exec(url);
  return scp ? { host: unbracket(scp[1]!), port: 22, protocol: 'ssh' } : null;
}

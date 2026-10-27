import type { NetworkInterfaceInfo } from 'node:os';

import { isPrivateIpv4, type TUNNEL_KINDS } from '@suite/contracts';
import type { Target } from '@suite/egress';

// The tunnel tools a share runs (sites Phase 3 plan §3.4): cloudflared's quick tunnel (the managed build or the
// user's own), and the user's own ngrok or Expose. Each runs as argv pointing at the share listener on 127.0.0.1; a
// token goes only in the child's environment, never in argv; ngrok gets a config of {brand}'s that turns its local
// inspector off. The public URL is read from the tool's output and pattern-checked before anything shows it. The
// hosts are what each tool connects to, listed in the egress ledger for the share's lifetime.

export type TunnelKind = (typeof TUNNEL_KINDS)[number];

export interface TunnelSpec {
  kind: TunnelKind;
  /** The names looked up on PATH. */
  programs: readonly string[];
  /** The variable the token goes in; null when {brand} passes none. */
  tokenEnv: string | null;
  /** What the tool connects to, for the egress ledger. */
  hosts: readonly Target[];
  /** A config file the tool is given (its text), or null. */
  config: string | null;
  /** Variables of the user's own the tool would read, left out of its environment. */
  dropEnv: RegExp | null;
  argv: (port: number, configFile: string | null) => string[];
  /** The public URL one line of output names, with a trailing slash, or null. */
  urlIn: (line: string) => string | null;
}

const CLOUDFLARE_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com(?![a-z0-9.\-/?#])/;
/** An https origin with a plain host and nothing after it: never a path, query or fragment. */
const HTTPS_ORIGIN = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

const origin = (candidate: string | undefined): string | null =>
  candidate !== undefined && HTTPS_ORIGIN.test(candidate) ? `${candidate}/` : null;

function ngrokUrl(line: string): string | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof entry !== 'object' || entry === null) return null;
  const { msg, url } = entry as { msg?: unknown; url?: unknown };
  return msg === 'started tunnel' && typeof url === 'string' ? origin(url) : null;
}

export const TUNNELS: Readonly<Record<TunnelKind, TunnelSpec>> = {
  cloudflare: {
    kind: 'cloudflare',
    programs: ['cloudflared'],
    tokenEnv: null,
    hosts: [
      { host: 'api.trycloudflare.com', port: 443, protocol: 'https' },
      { host: 'region1.v2.argotunnel.com', port: 7844, protocol: 'tcp' },
      { host: 'region2.v2.argotunnel.com', port: 7844, protocol: 'tcp' },
    ],
    // An empty config of {brand}'s, so cloudflared never reads ~/.cloudflared or /etc/cloudflared, nor TUNNEL_*.
    config: '',
    dropEnv: /^TUNNEL_/,
    argv: (port, configFile) => [
      'tunnel',
      '--config',
      configFile ?? '',
      '--no-autoupdate',
      '--protocol',
      'http2',
      '--metrics',
      '127.0.0.1:0',
      '--url',
      `http://127.0.0.1:${port}`,
    ],
    urlIn: (line) => origin(CLOUDFLARE_URL.exec(line)?.[0]),
  },
  ngrok: {
    kind: 'ngrok',
    programs: ['ngrok'],
    tokenEnv: 'NGROK_AUTHTOKEN',
    // The agent's documented endpoint (TLS on 443).
    hosts: [{ host: 'connect.ngrok-agent.com', port: 443, protocol: 'tcp' }],
    config: 'version: "3"\nagent:\n  web_addr: false\n  update_check: false\n',
    dropEnv: null,
    argv: (port, configFile) => [
      'http',
      `127.0.0.1:${port}`,
      '--log',
      'stdout',
      '--log-format',
      'json',
      '--config',
      configFile ?? '',
    ],
    urlIn: ngrokUrl,
  },
  expose: {
    kind: 'expose',
    programs: ['expose'],
    // Expose keeps its own token (`expose token`); {brand} stores none for it.
    tokenEnv: null,
    hosts: [{ host: 'sharedwithexpose.com', port: 443, protocol: 'tcp' }],
    config: null,
    dropEnv: null,
    argv: (port) => ['share', `http://127.0.0.1:${port}`],
    // `Public HTTPS: https://…`, or its table row `│ Public URL │ https://… │`, colours stripped first.
    urlIn: (line) =>
      origin(/\bPublic (?:HTTPS|URL)\b[\s:│|]{0,64}(https:\/\/[^\s│|]{1,256})/.exec(stripAnsi(line))?.[1]),
  },
};

/** A terminal's colour and cursor codes: ESC, `[`, parameters, a letter. */
const ANSI_CODE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;?]{0,32}[A-Za-z]`, 'g');
/** A terminal line without its colour and cursor codes. */
const stripAnsi = (line: string): string => line.replace(ANSI_CODE, '');

/** Replaces each token in a line of the tool's output: some tools print their token in an error. */
export function scrubTokens(tokens: readonly string[]): (line: string) => string {
  const secret = tokens.filter((token) => token.length > 0);
  return (line) => secret.reduce((text, token) => text.replaceAll(token, '[token]'), line);
}

/** The tool's environment: the clean one, plus its token in the tool's own variable. */
export function tunnelEnv(
  base: NodeJS.ProcessEnv,
  spec: TunnelSpec,
  token: string | null,
): NodeJS.ProcessEnv {
  return spec.tokenEnv === null || token === null ? { ...base } : { ...base, [spec.tokenEnv]: token };
}

/** This computer's private IPv4 addresses, where a LAN share may listen. */
export function lanAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
): { name: string; address: string }[] {
  const found: { name: string; address: string }[] = [];
  for (const [name, entries] of Object.entries(interfaces))
    for (const entry of entries ?? [])
      if (entry.family === 'IPv4' && !entry.internal && isPrivateIpv4(entry.address))
        found.push({ name: name.slice(0, 64), address: entry.address });
  return found.slice(0, 32);
}

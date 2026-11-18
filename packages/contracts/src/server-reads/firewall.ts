import { z } from 'zod';

// A Server's ufw firewall as its reader returns it (deploy Phase 2 plan §3.5, 2.31.0), shared by {applet.deploy} and
// {applet.monitor}'s hardening checks (monitor applet design §4.8, §4.13, 2.59.0), with the address checks its rules
// use.

export const FIREWALL_ACTIONS = ['allow', 'deny', 'limit'] as const;
export const FIREWALL_PROTOCOLS = ['tcp', 'udp', 'any'] as const;

/** One ufw rule (§3.5): `from` is 'any' or an IPv4 or IPv6 address or CIDR; `toPort` ends a port range. */
export interface FirewallRule {
  action: (typeof FIREWALL_ACTIONS)[number];
  port: number;
  toPort: number | null;
  proto: (typeof FIREWALL_PROTOCOLS)[number];
  from: string;
  comment: string;
}

export interface ServerFirewall {
  active: boolean;
  defaultIncoming: 'deny' | 'allow' | 'reject';
  rules: FirewallRule[];
}

export const FIREWALL_RULES_MAX = 100;
/** The longest `from` ufw takes: an IPv6 address with an embedded IPv4 one and a prefix is 49 characters. */
export const FIREWALL_FROM_MAX_LENGTH = 64;

const isIPv4 = (value: string): boolean =>
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(value);

function isIPv6(value: string): boolean {
  let address = value;
  let words = 8;
  const lastColon = address.lastIndexOf(':');
  if (address.includes('.')) {
    if (!isIPv4(address.slice(lastColon + 1))) return false;
    address = `${address.slice(0, lastColon + 1)}0`; // the dotted quad counts as two words, one placeholder plus one
    words = 7;
  }
  const halves = address.split('::');
  if (halves.length > 2) return false;
  const groups = (half: string): string[] | null => {
    if (half === '') return [];
    const parts = half.split(':');
    return parts.every((part) => /^[0-9A-Fa-f]{1,4}$/.test(part)) ? parts : null;
  };
  const head = groups(halves[0] ?? '');
  const tail = halves.length === 2 ? groups(halves[1] ?? '') : [];
  if (head === null || tail === null) return false;
  const count = head.length + tail.length;
  return halves.length === 2 ? count < words : count === words;
}

/** An IPv4 or IPv6 address, with an optional prefix length: what ufw takes after `from`. */
export function isCidr(value: string): boolean {
  const [address = '', prefix, extra] = value.split('/');
  if (extra !== undefined) return false;
  const v4 = isIPv4(address);
  if (!v4 && !isIPv6(address)) return false;
  if (prefix === undefined) return true;
  if (!/^(?:0|[1-9]\d{0,2})$/.test(prefix)) return false;
  return Number(prefix) <= (v4 ? 32 : 128);
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const port = z.number().int().min(1).max(65_535);

export const FirewallRuleSchema = z
  .strictObject({
    action: z.enum(FIREWALL_ACTIONS),
    port,
    toPort: port.nullable(),
    proto: z.enum(FIREWALL_PROTOCOLS),
    from: z
      .string()
      .max(FIREWALL_FROM_MAX_LENGTH)
      .refine((from) => from === 'any' || isCidr(from), "Must be 'any', an IP address or a CIDR"),
    comment: z.string().regex(/^[A-Za-z0-9 ._-]{0,64}$/, 'Letters, digits, spaces and . _ - only'),
  })
  .refine((rule) => rule.toPort === null || rule.toPort >= rule.port, {
    message: 'A range ends at or after its start',
    path: ['toPort'],
  })
  .refine((rule) => rule.toPort === null || rule.proto !== 'any', {
    message: 'A port range needs tcp or udp',
    path: ['proto'],
  });

export const ServerFirewallSchema = z.object({
  active: z.boolean(),
  defaultIncoming: z.enum(['deny', 'allow', 'reject']),
  rules: z.array(FirewallRuleSchema).max(FIREWALL_RULES_MAX),
});

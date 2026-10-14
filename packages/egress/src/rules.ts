import type { EgressProtocol, EgressPurpose, EgressSource } from '@suite/contracts';

// Allow rules (suite principles §3.2). Hosts compare exactly, case-insensitively, with IPv6 brackets stripped: no
// wildcards and no subdomains, so a rule allows the one host its configuration names.

export interface AllowRule {
  host: string;
  /** Unset: any port. */
  port?: number;
  protocol: EgressProtocol;
  purpose: EgressPurpose;
  /** ISO time; the rule is dropped on the first check at or after it. */
  expiresAt?: string;
}

export interface Target {
  host: string;
  port: number;
  /** What is asked for: `tcp` or `ssh` for a raw socket, `tls` for connectTls, `https` for fetch. */
  protocol: EgressProtocol;
}

/** The rule protocols that cover each kind of request. */
const COVERED_BY: Readonly<Record<EgressProtocol, readonly EgressProtocol[]>> = {
  tcp: ['tcp', 'ssh', 'tls'],
  ssh: ['tcp', 'ssh', 'tls'],
  tls: ['tls'],
  https: ['https'],
};

export function normalizeHost(host: string): string {
  const trimmed = host.trim().toLowerCase();
  return trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
}

/** Whether one rule (its purpose aside) covers `target`: the same host, its port or any, a covering protocol. */
export function ruleCovers(rule: Pick<AllowRule, 'host' | 'port' | 'protocol'>, target: Target): boolean {
  return (
    normalizeHost(rule.host) === normalizeHost(target.host) &&
    (rule.port === undefined || rule.port === target.port) &&
    COVERED_BY[target.protocol].includes(rule.protocol)
  );
}

/** One string per source, for maps and comparisons. */
export function sourceKey(source: EgressSource): string {
  switch (source.kind) {
    case 'download':
      return `download:${source.jobId}`;
    case 'update':
      return 'update:';
    default:
      return `${source.kind}:${source.id}`;
  }
}

interface Entry {
  rule: AllowRule;
  owner: string;
  expiresAt: number | null;
  /** Registered by replaceOwner (a configuration's standing rules), not by add (a one-off's). */
  standing: boolean;
}

/** The live rules of one gate. */
export class RuleSet {
  private entries: Entry[] = [];

  /** Adds a one-off rule; the returned function removes it again. */
  add(rule: AllowRule): () => void {
    return this.push(rule, false);
  }

  /** Replaces the standing rules `owner` registered here with `rules`; its one-off rules stay. */
  replaceOwner(owner: EgressSource, rules: AllowRule[]): void {
    const key = sourceKey(owner);
    this.entries = this.entries.filter((e) => !(e.standing && e.owner === key));
    for (const rule of rules) this.push(rule, true);
  }

  /** Removes every rule of `owner`, standing and one-off: its configuration changed or is gone. */
  revokeOwner(owner: EgressSource): void {
    const key = sourceKey(owner);
    this.entries = this.entries.filter((e) => e.owner !== key);
  }

  private push(rule: AllowRule, standing: boolean): () => void {
    const entry: Entry = {
      rule,
      owner: sourceKey(rule.purpose.source),
      expiresAt: rule.expiresAt === undefined ? null : Date.parse(rule.expiresAt),
      standing,
    };
    this.entries.push(entry);
    return () => {
      this.entries = this.entries.filter((e) => e !== entry);
    };
  }

  /** The first live rule that covers `target`, dropping expired ones on the way. */
  find(target: Target, now: Date): AllowRule | null {
    return this.match(target, now, null)?.rule ?? null;
  }

  /** Whether one of `owner`'s live rules covers `target`. */
  coversFor(target: Target, owner: EgressSource, now: Date): boolean {
    return this.match(target, now, sourceKey(owner)) !== undefined;
  }

  private match(target: Target, now: Date, owner: string | null): Entry | undefined {
    const time = now.getTime();
    this.entries = this.entries.filter((e) => e.expiresAt === null || e.expiresAt > time);
    return this.entries.find((e) => (owner === null || e.owner === owner) && ruleCovers(e.rule, target));
  }
}

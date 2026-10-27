import type { Site, SystemChange, SystemChangeKind } from '@suite/contracts';

// The System integration panel's rules (local sites Phase 3 plan §3.2), as plain functions of the contract's values.

/** The rows in the panel's order: names, HTTPS, ports. Undo everything goes the other way. */
export const SYSTEM_KINDS: readonly SystemChangeKind[] = ['testNames', 'caTrust', 'lowPorts'];

/**
 * What the row offers: Turn on while off, Undo while on or changed outside. Ports where they need no system change
 * (macOS and Windows: §3.2.4) are a toggle.
 */
export function rowAction(change: SystemChange): 'apply' | 'undo' | 'toggle' {
  if (change.kind === 'lowPorts' && !change.available) return 'toggle';
  return change.state === 'off' ? 'apply' : 'undo';
}

/** Undo everything (§3.2.1, "Leaving"): each change that is on, ports first, then the CA, then names. */
export function undoOrder(changes: readonly SystemChange[]): SystemChangeKind[] {
  return [...SYSTEM_KINDS].reverse().filter((kind) => {
    const change = changes.find((c) => c.kind === kind);
    return change !== undefined && change.state !== 'off' && rowAction(change) === 'undo';
  });
}

/**
 * The main site's `.test` name the hosts block doesn't hold yet (§3.2.2: hosts files take main sites only, and a new
 * site waits for Update hosts file), or null.
 */
export function hostsMissing(site: Site, change: SystemChange | undefined): string | null {
  if (change?.state !== 'on' || change.mechanism !== 'hostsBlock' || site.branch !== null) return null;
  const name = `${site.slug}.test`;
  return (change.detail.names ?? []).includes(name) ? null : name;
}

/** A certificate fingerprint as people compare it: its first 16 hex digits, upper case, in groups of four. */
export const fingerprintText = (hex: string): string =>
  (
    hex
      .slice(0, 16)
      .toUpperCase()
      .match(/.{1,4}/g) ?? []
  ).join(' ');

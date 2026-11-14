import { brand } from '@suite/brand';
import { APPLET_IDS, toSuiteError, type LedgerEntry, type SuiteError } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { computed, ref, shallowRef } from 'vue';

import { brandAppletName } from '#app/shared/applet-name';

// The Network ledger as Settings → Network shows it (suite principles §3.4): rows grouped by applet, each with the
// configuration that owns it.

export interface LedgerGroup {
  /** An applet id, or 'suite' for the rows of the shell and the core. */
  id: string;
  label: string;
  rows: LedgerEntry[];
}

/** Rows of the suite itself rather than one applet. */
const SUITE_APPLETS = new Set(['shell', 'core']);
const SWITCHER: readonly string[] = APPLET_IDS;

const appletLabel = (id: string): string => brandAppletName(id) ?? id;

/** Applets in switcher order, then any this version doesn't know, then {brand}; hosts sorted in each group. */
export function groupLedger(rows: readonly LedgerEntry[]): LedgerGroup[] {
  const groups = new Map<string, LedgerEntry[]>();
  for (const row of rows) {
    const id = SUITE_APPLETS.has(row.applet) ? 'suite' : row.applet;
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  const rank = (id: string): number =>
    id === 'suite' ? Infinity : SWITCHER.includes(id) ? SWITCHER.indexOf(id) : SWITCHER.length;
  return [...groups]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([id, members]) => ({
      id,
      label: id === 'suite' ? brand.name : appletLabel(id),
      rows: [...members].sort((a, b) => a.host.localeCompare(b.host) || a.port - b.port),
    }));
}

export type OwnerKey =
  | 'connection'
  | 'connectionGone'
  | 'draft'
  | 'server'
  | 'serverGone'
  | 'account'
  | 'accountGone'
  | 'provider'
  | 'providerGone'
  | 'download'
  | 'update'
  | 'tunnel'
  | 'site'
  | 'siteGone'
  // Review Phase 3 plan §3.1.4: a review window's hosts, while it is open.
  | 'reviewWindow'
  // WP 5.20: a git sync target's remote, noted (git's own sockets bypass the gate).
  | 'sync'
  // WP 5.2: the driver registry's signed list, by host.
  | 'registry'
  // Monitor applet design §4.15 (2.59.0): vulnerability and end-of-life data, while its setting is on.
  | 'feed';

/** The locale key (network.owner.<key>) and name for what configured a row. */
export function ownerOf(row: LedgerEntry): { key: OwnerKey; name: string | null } {
  const { source, sourceName: name } = row;
  switch (source.kind) {
    case 'connection':
      // The core tests an unsaved connection under a 'draft:<id>' owner, whose rule ends with the test.
      if (source.id.startsWith('draft:')) return { key: 'draft', name };
      return { key: name === null ? 'connectionGone' : 'connection', name };
    case 'server':
      return { key: name === null ? 'serverGone' : 'server', name };
    case 'account':
      return { key: name === null ? 'accountGone' : 'account', name };
    case 'provider':
      return { key: name === null ? 'providerGone' : 'provider', name };
    case 'site':
      return { key: name === null ? 'siteGone' : 'site', name };
    default:
      return { key: source.kind, name };
  }
}

/** Where a row's Open goes: the command that shows its owner, when it still exists. */
export function ownerLink(row: LedgerEntry): { command: string; args: unknown } | null {
  const { source, sourceName } = row;
  if (source.kind === 'connection' && sourceName !== null)
    return { command: 'connections.edit', args: { connectionId: source.id } };
  if (source.kind === 'server' && sourceName !== null)
    return { command: 'settings.open', args: { section: 'servers' } };
  if (source.kind === 'update') return { command: 'settings.open', args: { section: 'general' } };
  if (source.kind === 'registry') return { command: 'settings.open', args: { section: 'drivers' } };
  return null;
}

/** host:port, with an IPv6 host in brackets. */
export const hostPort = (row: Pick<LedgerEntry, 'host' | 'port'>): string =>
  row.host.includes(':') ? `[${row.host}]:${row.port}` : `${row.host}:${row.port}`;

/** egress.ledger, loaded on demand. */
export function useLedger(core: CoreClient) {
  const rows = shallowRef<LedgerEntry[]>([]);
  const loading = ref(false);
  const error = shallowRef<SuiteError | null>(null);
  async function refresh(): Promise<void> {
    loading.value = true;
    try {
      rows.value = await core.egress.ledger();
      error.value = null;
    } catch (cause) {
      error.value = toSuiteError(cause);
    } finally {
      loading.value = false;
    }
  }
  return { rows, groups: computed(() => groupLedger(rows.value)), loading, error, refresh };
}

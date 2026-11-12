import { defaultAccountHost, serverHops, type EgressSource, type LedgerEntry } from '@suite/contracts';
import { ruleCovers, sourceKey } from '@suite/egress';

import { hostEndpoints } from '../accounts/hosts';
import { providerIdOf, providerRules } from '../ai/egress';
import { egressOf, runtimeInternals } from '../runtime/internals';
import type { CoreServices } from '../services';
import { endpointRules, firstHopRule, type HostRule } from './owners';

// egress.ledger (suite principles §3.4): the core's rows, named after the configuration that owns them, then the main
// process's (the update check). A row is allowed while a live rule covers it, or while its owner's configuration as it
// is now still needs that host: changing a connection's host or deleting it ends its old rows' permission.

/** How long egress.ledger waits for the main process's rows before listing the core's alone. */
const MAIN_TIMEOUT_MS = 2_000;

type Services = Pick<CoreServices, 'store' | 'main' | 'connections' | 'drivers'>;

interface Owner {
  name: string | null;
  /** The rules its configuration needs now; none once it's gone. */
  needs: HostRule[];
}

function defaultPort(services: Services, engine: string): number | null {
  try {
    return services.drivers.get(engine).info.defaultPort;
  } catch {
    return null;
  }
}

async function ownerOf(
  services: Services,
  source: EgressSource,
  resolveHops: Parameters<typeof firstHopRule>[1],
): Promise<Owner> {
  const { store } = services;
  switch (source.kind) {
    case 'connection': {
      const config = store.connections.get(source.id);
      if (!config) return { name: null, needs: [] };
      // 2.55.0: through a saved Server, the Server's route; one that's gone allows nothing (the open fails).
      const server = config.sshServerId ? store.servers.get(config.sshServerId) : null;
      if (config.sshServerId && !server) return { name: config.name, needs: [] };
      const hops = server ? serverHops(server) : (config.ssh?.hops ?? []);
      const needs =
        hops.length > 0
          ? await firstHopRule(hops, resolveHops)
          : endpointRules(config, defaultPort(services, config.engine));
      return { name: config.name, needs };
    }
    case 'server': {
      const server = store.servers.get(source.id);
      if (!server) return { name: null, needs: [] };
      return { name: server.name, needs: await firstHopRule(serverHops(server), resolveHops) };
    }
    case 'account': {
      // Review design §3.12: a saved sign-in keeps its host's rules; one in progress (a flow id) has no record.
      const account = store.accounts.get(source.id);
      if (!account) return { name: null, needs: [] };
      // Review Phase 3 plan §3.3.1: a GitLab account's rows are named GitLab, with GitLab's rules.
      const named = account.kind === 'gitlab' ? 'GitLab' : 'GitHub';
      const where = account.host === defaultAccountHost(account.kind) ? '' : ` ${account.host}`;
      return {
        name: `${named}${where} (${account.login})`,
        needs: hostEndpoints(account.host, account.kind).rules,
      };
    }
    case 'site':
      // Local sites design §4.8: a branch run's git fetch, whose one-off rule ended with it.
      return { name: store.sites.get(source.id)?.name ?? null, needs: [] };
    case 'provider': {
      // WP 5.16 plan §3.2: an AI provider's rows are named after it, and need its host only while AI is on. Other
      // providers (sites' loopback probe) have no record.
      const id = providerIdOf(source);
      const provider = id === null ? null : store.ai.provider(id);
      if (!provider) return { name: null, needs: [] };
      return { name: provider.name, needs: store.ai.state().enabled ? providerRules(provider.baseUrl) : [] };
    }
    default:
      return { name: null, needs: [] };
  }
}

/** main.egress.ledger, best effort: a main process that can't answer (tests, an older main) has no rows. */
async function mainRows(main: CoreServices['main']): Promise<LedgerEntry[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<LedgerEntry[]>((resolve) => {
    timer = setTimeout(() => resolve([]), MAIN_TIMEOUT_MS);
  });
  try {
    return await Promise.race([main.main.egress.ledger(), timeout]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function ledgerEntries(services: Services): Promise<LedgerEntry[]> {
  const gate = egressOf(services);
  // Hand-built services (handler tests) have no runtime: their SSH hops are compared as written.
  const resolveHops = gate
    ? runtimeInternals(services).ssh.resolveHops
    : () => Promise.reject(new Error('no SSH runtime'));
  const rows =
    gate?.ledger() ??
    services.store.egressLedger.list().map((row) => ({ ...row, sourceName: null, allowed: false }));
  const owners = new Map<string, Promise<Owner>>();
  const core = await Promise.all(
    rows.map(async (row) => {
      const key = sourceKey(row.source);
      let owner = owners.get(key);
      if (!owner) owners.set(key, (owner = ownerOf(services, row.source, resolveHops)));
      const { name, needs } = await owner;
      return {
        ...row,
        sourceName: name,
        allowed: row.allowed || needs.some((rule) => ruleCovers(rule, row)),
      };
    }),
  );
  return [...core, ...(await mainRows(services.main))];
}

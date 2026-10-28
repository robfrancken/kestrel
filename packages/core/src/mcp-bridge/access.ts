import { suiteError, type EnvironmentTag, type McpAccess } from '@suite/contracts';

import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices } from '#core/services';
import { linkedTags } from '#core/snapshots/targets';
import type { McpAccessRecord } from '#core/store/types';

// WP 5.18 plan §3.1.4: which connections agents may read, held by the core in its own table, never on a connection or
// in settings. Writes need read and are refused on a protected connection; read on a protected one needs its name
// typed, enforced here and not only in the dialog. A connection that becomes protected after it was opted in needs
// confirming again, and until then agents can't see it. The mock's copy (mock-core/src/runtime/mcp.ts) matches.

const PROTECTED_TAGS: ReadonlySet<EnvironmentTag> = new Set(['staging', 'production']);

/**
 * The coordinator's rule (review of #430): protected when its own tag is staging or production, when its effective
 * policy is, or when it is linked to a staging or production Project environment. The tag counts on its own, so
 * lowering production's execute rung to allow doesn't unprotect it. The mock and the UI use the same rule.
 */
export function isProtectedConnection(
  services: Pick<CoreServices, 'store' | 'connections'>,
  connectionId: string,
): boolean {
  const config = services.store.connections.get(connectionId);
  if (config && PROTECTED_TAGS.has(config.environment)) return true;
  if (runtimeInternals(services).protection.connectionPolicy(connectionId).protected) return true;
  return linkedTags(services, connectionId).some((tag) => PROTECTED_TAGS.has(tag));
}

function view(services: Pick<CoreServices, 'store' | 'connections'>, record: McpAccessRecord): McpAccess {
  return {
    connectionId: record.connectionId,
    read: true,
    writes: record.writes,
    needsConfirm: !record.confirmedProtected && isProtectedConnection(services, record.connectionId),
    updatedAt: record.updatedAt,
  };
}

/** The opted-in connections. */
export const listAccess = (services: Pick<CoreServices, 'store' | 'connections'>): McpAccess[] =>
  services.store.mcp.access().map((record) => view(services, record));

const refused = (reason: 'protectedEnvironment' | 'nameMismatch', message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

/** `mcp.access.set`: NOT_FOUND for an unknown connection; INVALID_INPUT `protectedEnvironment` or `nameMismatch`. */
export function setAccess(
  services: Pick<CoreServices, 'store' | 'connections'>,
  params: { connectionId: string; read: boolean; writes: boolean; confirmName?: string | undefined },
): McpAccess {
  const { store } = services;
  const config = store.connections.get(params.connectionId);
  if (!config) throw suiteError('NOT_FOUND', `Connection ${params.connectionId} not found`);
  if (!params.read) {
    store.mcp.removeAccess(config.id);
    return {
      connectionId: config.id,
      read: false,
      writes: false,
      needsConfirm: false,
      updatedAt: new Date().toISOString(),
    };
  }
  const guarded = isProtectedConnection(services, config.id);
  if (guarded && params.writes)
    throw refused('protectedEnvironment', 'Agents can’t write to a protected connection');
  const confirmed =
    store.mcp.accessFor(config.id)?.confirmedProtected === true || params.confirmName === config.name;
  if (guarded && !confirmed)
    throw refused('nameMismatch', `Type the connection’s name, ${config.name}, to let agents read it`);
  return view(
    services,
    store.mcp.setAccess({ connectionId: config.id, writes: params.writes, confirmedProtected: guarded }),
  );
}

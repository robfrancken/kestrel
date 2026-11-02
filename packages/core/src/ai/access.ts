import { suiteError, type AiAccess, type AiBlocked } from '@suite/contracts';

import { isProtectedConnection } from '../runtime/protection';
import type { CoreServices } from '../services';
import type { AiAccessRecord } from '../store/types';

// Which connections AI may read (WP 5.16 plan §3.3.1), held by the core in its own table, never on a connection or in
// settings. Turning a protected connection on needs its name typed, enforced here and not only in the dialog. A
// connection that becomes protected after it was opted in needs confirming again, and until then its context is
// blocked. MCP's opt-in (mcp-bridge/access.ts) is a separate one, for a different reader.

type Services = Pick<CoreServices, 'store' | 'connections'>;

function view(services: Services, record: AiAccessRecord): AiAccess {
  return {
    connectionId: record.connectionId,
    needsConfirm: !record.confirmedProtected && isProtectedConnection(services, record.connectionId),
    updatedAt: record.updatedAt,
  };
}

/** The opted-in connections. */
export const listAiAccess = (services: Services): AiAccess[] =>
  services.store.ai.access().map((record) => view(services, record));

/** `ai.access.set`: NOT_FOUND for an unknown connection; INVALID_INPUT `nameMismatch`. Off answers null. */
export function setAiAccess(
  services: Services,
  params: { connectionId: string; enabled: boolean; confirmName?: string | undefined },
): AiAccess | null {
  const { store } = services;
  const config = store.connections.get(params.connectionId);
  if (!config) throw suiteError('NOT_FOUND', `Connection ${params.connectionId} not found`);
  if (!params.enabled) {
    store.ai.removeAccess(config.id);
    return null;
  }
  const guarded = isProtectedConnection(services, config.id);
  if (guarded && params.confirmName !== config.name)
    throw suiteError(
      'INVALID_INPUT',
      `Type the connection’s name, ${config.name}, to let AI read its schema`,
      {
        data: { reason: 'nameMismatch' },
      },
    );
  return view(services, store.ai.setAccess({ connectionId: config.id, confirmedProtected: guarded }));
}

/** Why a connection's context can't be built: not opted in, or protected since without being confirmed again. */
export function accessBlocked(
  services: Services,
  connectionId: string,
): Extract<AiBlocked, 'noAccess' | 'needsConfirm'> | null {
  const record = services.store.ai.accessFor(connectionId);
  if (!record) return 'noAccess';
  return view(services, record).needsConfirm ? 'needsConfirm' : null;
}

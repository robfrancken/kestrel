import { BACKUP_SLUG_PATTERN, HEARTBEATS_MAX, suiteError, type ServerHeartbeat } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { OriginPort } from '#core/services';
import type { AppStore, ServerStoreSecretKey, StoredSecret } from '#core/store/types';
import { heartbeatKey } from './changes/areas/heartbeat';
import { listHeartbeatUnits } from './changes/areas/heartbeat-read';

// deploy.heartbeats.* (deploy Phase 4 plan §3.5, DEPLOY-42): a heartbeat's URL, taken write-only and kept encrypted in
// the Server's secrets (`heartbeat:<slug>`), and the list: each heartbeat the core holds a URL for or the Server has
// units of, by its host alone. No answer, event, log or error holds a URL; the change-set engine reads one through
// `secret` only to render the file the job's Server pings from (changes/areas/heartbeat.ts).

const PREFIX = heartbeatKey('');

export interface DeployHeartbeats {
  /** NOT_FOUND for a Server that isn't saved. */
  list(
    serverId: string,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ heartbeats: ServerHeartbeat[] }>;
  /** Encrypts and keeps the URL (checked by the contract's schema); a Server keeps at most HEARTBEATS_MAX. */
  setUrl(params: { serverId: string; slug: string; secret: string }): Promise<void>;
  /** A heartbeat's URL for the change-set engine, by its store key; null when the core holds none. */
  secret(serverId: string, key: string): Promise<string | null>;
}

export interface DeployHeartbeatsDeps {
  store: Pick<AppStore, 'servers' | 'serverSecrets'>;
  encrypt(plaintext: string): Promise<StoredSecret>;
  decrypt(stored: StoredSecret): Promise<string>;
  /** A connected session to the Server; the caller closes it. */
  open(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<SshSession>;
}

/** The slug a store key names, when it is a heartbeat's. */
function slugOf(key: string): string | null {
  const slug = key.startsWith(PREFIX) ? key.slice(PREFIX.length) : '';
  return BACKUP_SLUG_PATTERN.test(slug) ? slug : null;
}

/** The host a URL pings, never its path; null when the URL can't be read. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

export function createDeployHeartbeats(deps: DeployHeartbeatsDeps): DeployHeartbeats {
  const { store } = deps;

  function requireServer(serverId: string): void {
    if (!store.servers.get(serverId)) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
  }

  /** The heartbeats whose URL the core holds, each with its host; null when the URL can't be decrypted here. */
  async function urlHosts(serverId: string): Promise<Map<string, string | null>> {
    const hosts = new Map<string, string | null>();
    for (const key of store.serverSecrets.keys(serverId, PREFIX)) {
      const slug = slugOf(key);
      const stored = slug === null ? null : store.serverSecrets.get(serverId, key);
      if (slug === null || stored === null) continue;
      hosts.set(slug, await deps.decrypt(stored).then(hostOf, () => null));
    }
    return hosts;
  }

  return {
    async list(serverId, origin, signal) {
      requireServer(serverId);
      const hosts = await urlHosts(serverId);
      const session = await deps.open(serverId, origin, signal);
      const units = await listHeartbeatUnits(session, signal).finally(() => session.close());
      const slugs = [...new Set([...hosts.keys(), ...units.keys()])].sort().slice(0, HEARTBEATS_MAX);
      return {
        heartbeats: slugs.map((slug) => ({
          slug,
          host: hosts.get(slug) ?? null,
          urlSet: hosts.has(slug),
          every: units.get(slug)?.every ?? null,
          after: units.get(slug)?.after ?? null,
          installed: units.has(slug),
        })),
      };
    },

    async setUrl({ serverId, slug, secret }) {
      requireServer(serverId);
      const key: ServerStoreSecretKey = heartbeatKey(slug);
      const held = store.serverSecrets.keys(serverId, PREFIX);
      if (!held.includes(key) && held.length >= HEARTBEATS_MAX)
        throw suiteError('INVALID_INPUT', `A Server keeps at most ${HEARTBEATS_MAX} heartbeats`, {
          hint: 'Give one of its heartbeats the new URL instead.',
        });
      store.serverSecrets.set(serverId, key, await deps.encrypt(secret));
    },

    async secret(serverId, key) {
      const slug = slugOf(key);
      const stored = slug === null ? null : store.serverSecrets.get(serverId, heartbeatKey(slug));
      return stored === null ? null : deps.decrypt(stored);
    },
  };
}

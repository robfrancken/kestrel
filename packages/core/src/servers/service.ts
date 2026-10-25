import {
  suiteError,
  type Server,
  type ServerDraft,
  type ServerSecretKey,
  type ServerTestResult,
  type ServerUse,
  type SshHop,
} from '@suite/contracts';
import type { EgressGate } from '@suite/egress';
import type { SshSession } from '@suite/ssh';

import type { SavedPathGrants } from '../files/saved-grants';
import { EGRESS_REASONS, serverOwner, standingGrant } from '../egress';
import type { EventBus, OriginPort } from '../services';
import type { AppStore } from '../store/types';
import { requireHopKeys } from '../runtime/connection-files';
import { createHostKeyVerifier } from '../runtime/host-keys';
import type { PromptManager } from '../runtime/prompts';
import type { RuntimeSecretBroker } from '../runtime/secrets';
import type { SshApi } from '../runtime/ssh-api';
import { firstHopSockets, sshChainBasics, sshFailure } from '../runtime/tunnel';

// servers.* (suite integration design §3.5, §4.2): shared SSH Servers every applet uses. Their secrets go through
// the secret broker's Server path and never reach the renderer, logs or errors; host keys go through the same
// known-hosts trust as database tunnels.

export interface ServersService {
  list(): Server[];
  /** NOT_FOUND for an unknown id. */
  get(serverId: string): Server;
  create(draft: ServerDraft): Server;
  update(serverId: string, draft: ServerDraft): Server;
  /** SERVER_IN_USE (with `data.uses`) while any Project links to it. */
  remove(serverId: string): void;
  /** Connects through the jump hosts, runs `true` and reports the round trip. */
  test(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<ServerTestResult>;
  /**
   * A connected exec session for applet core code (`servers.open`, not an RPC method). The caller closes it.
   * `applet` is whose connection the Network ledger lists it as (default 'shell').
   */
  open(
    serverId: string,
    origin: OriginPort,
    signal?: AbortSignal,
    applet?: string,
    login?: ServerLogin,
  ): Promise<SshSession>;
}

export interface ServersDeps {
  store: AppStore;
  events: EventBus;
  ssh: SshApi;
  prompts: PromptManager;
  secrets: RuntimeSecretBroker;
  /** The core's egress gate: a Server's first hop connects through it (suite principles §3.2). */
  egress: EgressGate;
  /** The keys the user chose in main's dialogs: a Server's hops sign in with only those (ROB-121). */
  savedGrants: SavedPathGrants;
}

/** The secret a hop asks for: the Server's own for the last hop, else the jump host's. */
function secretKeyFor(hop: number, last: number, kind: 'password' | 'passphrase'): ServerSecretKey {
  if (hop === last) return kind;
  return kind === 'password' ? `hopPassword:${hop}` : `hopPassphrase:${hop}`;
}

/**
 * Another user on the Server's last hop, by key only (deploy Phase 3 plan §2 choice 7): the sshd guard's proof that the
 * deploy user logs in. The record's jump hosts, host keys and key passphrases stay as they are; the last hop tries the
 * agent and key files only (ResolvedSshHop.keysOnly, review of #320): the record's stored password is never offered
 * and keyboard-interactive is never tried, since they belong to the record's own user.
 */
export interface ServerLogin {
  user: string;
  keysOnly: true;
}

/** The Server's hops: its jump hosts, then the Server itself. */
export const hopsOf = (server: Server): SshHop[] => [
  ...server.jumpHosts,
  {
    alias: null,
    host: server.host,
    port: server.port,
    // An empty user lets ~/.ssh/config or the OS user fill it in.
    user: server.user === '' ? null : server.user,
    auth: server.auth,
    keyFile: server.keyPath,
  },
];

export function createServersService(deps: ServersDeps): ServersService {
  const { store, events, ssh, prompts, secrets, egress, savedGrants } = deps;
  const verifiers = createHostKeyVerifier({ store, ssh, prompts });

  const get = (serverId: string): Server => {
    const server = store.servers.get(serverId);
    if (!server) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
    return server;
  };
  const changed = (serverId: string, reason: 'created' | 'updated' | 'removed') =>
    events.broadcast('servers.changed', { serverId, reason });

  const open = async (
    serverId: string,
    origin: OriginPort,
    signal?: AbortSignal,
    applet = 'shell',
    login?: ServerLogin,
  ): Promise<SshSession> => {
    const record = get(serverId);
    if (login !== undefined && (record.auth === 'password' || record.auth === 'keyboardInteractive'))
      throw suiteError(
        'INVALID_INPUT',
        `${record.name} logs in with a password, so it can't log in as ${login.user} with a key`,
      );
    const server = login === undefined ? record : { ...record, user: login.user };
    // ROB-121: a key the user never chose is refused here, before @suite/ssh could read it.
    const hops = await ssh.resolveHops(await requireHopKeys(hopsOf(server), savedGrants));
    // The Server's rule (its resolved first hop), replaced on each connect and revoked when it changes or goes.
    const grant = standingGrant(egress, serverOwner(serverId), applet);
    const last = hops.length - 1;
    const verifier = verifiers({ connectionId: null, origin, ...(signal ? { signal } : {}) });
    if (login !== undefined) hops[last] = { ...hops[last]!, keysOnly: true };
    const basics = sshChainBasics(
      { store, prompts },
      { connectionId: null, origin, verifier, ...(signal ? { signal } : {}) },
    );
    // Belt and braces: keysOnly already keeps both methods off the last hop, and the record's secrets stay its own user's.
    const keysOnly = (hop: number) => login !== undefined && hop === last;
    try {
      return await ssh.openSshSession({
        ...basics,
        keyboardInteractive: (hop, request) =>
          keysOnly(hop) ? Promise.resolve(null) : basics.keyboardInteractive(hop, request),
        hops,
        ...firstHopSockets(egress, grant, hops, EGRESS_REASONS.server),
        getSecret: (hop, kind) =>
          keysOnly(hop) && kind === 'password'
            ? Promise.resolve(null)
            : secrets.getForServer(serverId, secretKeyFor(hop, last, kind), origin, signal),
      });
    } catch (error) {
      throw sshFailure(verifier, error, 'The SSH connection failed');
    }
  };

  return {
    list: () => store.servers.list(),
    get,
    create(draft) {
      const server = store.servers.insert(draft);
      changed(server.id, 'created');
      return server;
    },
    update(serverId, draft) {
      get(serverId);
      const server = store.servers.update(serverId, draft);
      // Its hosts may have changed: the next connect registers what it needs (suite principles §3.2).
      egress.revokeOwner(serverOwner(serverId));
      changed(serverId, 'updated');
      return server;
    },
    remove(serverId) {
      get(serverId);
      const uses: ServerUse[] = store.projectLinks.forTarget('shared', 'server', serverId).map((link) => ({
        kind: 'projectLink',
        projectId: link.projectId,
        projectName: store.projects.get(link.projectId)?.data.name ?? link.projectId,
        environmentKey: link.environmentKey,
      }));
      if (uses.length > 0)
        throw suiteError('SERVER_IN_USE', 'Unlink this Server from its Projects before removing it', {
          data: { uses },
        });
      store.servers.remove(serverId);
      egress.revokeOwner(serverOwner(serverId));
      changed(serverId, 'removed');
    },
    async test(serverId, origin, signal) {
      const session = await open(serverId, origin, signal);
      try {
        const started = performance.now();
        await session.exec('true', signal ? { signal } : {});
        return {
          ok: true,
          roundTripMs: Math.round(performance.now() - started),
          hops: get(serverId).jumpHosts.length + 1,
        };
      } finally {
        await session.close();
      }
    },
    open,
  };
}

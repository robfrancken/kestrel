import { isIP } from 'node:net';

import { suiteError, type Server } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { framedLines } from '#core/servers/frame';
import { newMarker, runRemote, withSignal } from '#core/servers/remote';
import { shellQuote } from '#core/util/shell-quote';
import type { AreaGuard } from '#core/applets/deploy/changes/area';
import type { SshdGuard } from '#core/applets/deploy/changes/script';
import { GUARD_SECONDS } from '../firewall';
import type { ProvisionRead } from './module';

// What the `user` and `ssh` steps share (deploy Phase 3 plan §3.5): sshd's guard. Every login that stays proves the
// change from a new session, the provisioning login and the deploy user, and the job checks the settings `sshd -T`
// would give each of them from where this machine connects. That place is read again over a session opened after the
// approval (review of #320), so a laptop that moved since the plan is checked from where it is now.

/** The script's first line, so tests can tell it apart. */
export const SSH_CONNECTION_HEADER = '# ssh connection (read-only)';

export interface SshdPlace {
  /** This machine's address as the Server sees it. */
  client: string;
  /** The address and port sshd answered on. */
  local: { address: string; port: number };
}

/** `$SSH_CONNECTION` (`<client> <port> <local address> <local port>`), IPv4 or IPv6; null for anything else. */
export function placeOf(connection: string | null): SshdPlace | null {
  const fields = (connection ?? '').trim().split(/\s+/);
  const [client = '', , address = '', port = ''] = fields;
  if (fields.length !== 4 || isIP(client) === 0 || isIP(address) === 0 || !/^\d{1,5}$/.test(port))
    return null;
  const local = Number(port);
  return local >= 1 && local <= 65_535 ? { client, local: { address, port: local } } : null;
}

const unknownPlace = (server: Server) =>
  suiteError('TOOL_FAILED', `Could not read where this machine connects to ${server.name} from`, {
    hint: 'Connect again, then plan the provisioning again.',
  });

/** The session's own `$SSH_CONNECTION`, framed with a random marker. */
export async function readPlace(session: SshSession, signal?: AbortSignal): Promise<SshdPlace | null> {
  const marker = newMarker();
  const output = await runRemote(
    session,
    [
      SSH_CONNECTION_HEADER,
      `K=${shellQuote(marker)}`,
      `printf '\\036%s\\037conn\\037%s\\n' "$K" "$(printf '%s' "$SSH_CONNECTION" | head -c 256 | tr -d '\\000-\\037\\177')"`,
    ].join('\n'),
    'read the SSH connection',
    { ...withSignal(signal), maxOutputBytes: 4096 },
  );
  const line = framedLines(output, marker).find(([key]) => key === 'conn');
  return placeOf(line?.[1] ?? null);
}

/** The step needs what the provisioning plan read: it is planned only as one of that plan's change sets. */
export function readOf(inspected: ProvisionRead | undefined, step: string): ProvisionRead {
  if (inspected === undefined)
    throw suiteError(
      'INTERNAL',
      `The ${step} step is planned only as part of a provisioning plan, from what it read`,
    );
  return inspected;
}

/**
 * sshd's guard for a change set of `server` that keeps the deploy user `user` logging in, expecting `expect` (`keyword
 * value` lines, as `sshd -T` prints them) for each login. Its recheck reads where this machine connects from again.
 */
export function sshdGuard(
  server: Server,
  user: string,
  connection: string | null,
  expect: string[],
): AreaGuard {
  const place = placeOf(connection);
  if (place === null) throw unknownPlace(server);
  const job: SshdGuard = {
    kind: 'sshd',
    seconds: GUARD_SECONDS,
    logins: [server.user, user],
    client: place.client,
    local: place.local,
    expect,
  };
  return {
    job,
    async recheck(session, signal) {
      const now = await readPlace(session, signal);
      if (now === null) throw unknownPlace(server);
      job.client = now.client;
      job.local = now.local;
    },
  };
}

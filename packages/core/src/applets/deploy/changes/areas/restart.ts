import type { ServerChangeRequest } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import type { AreaModule } from '../area';
import { isRestartable } from '../script';
import { readRestart, type RestartRead } from './upkeep-read';

// Restarting services (monitor applet design §4.9, MON-34; WP 16.18): `systemctl restart` for each unit named, the
// services needrestart lists. Each must be a service the Server has, running now, and never one whose restart would
// end the session or the system's own plumbing (sshd, D-Bus, systemd's own, the logins'): `unitNotRestartable`.
// Risk class `execute`.

type RestartRequest = Extract<ServerChangeRequest, { area: 'restart' }>;

const notRestartable = (message: string) =>
  refusal(
    'INVALID_INPUT',
    'unitNotRestartable',
    message,
    'Restart it on the server by hand, if you mean to.',
  );

export const restart: AreaModule<RestartRequest, RestartRead> = {
  reads(request) {
    for (const unit of request.units)
      if (!isRestartable(unit))
        throw notRestartable(`${unit} isn’t restarted from here: it keeps the server reachable`);
    return { paths: [], appUser: false, serves: true };
  },

  inspect: ({ request, session, signal }) => readRestart(session, request.units, signal),

  plan({ request, server, inspected }) {
    if (inspected === undefined) throw new Error('A restart is planned from what inspect read');
    for (const unit of request.units) {
      const state = inspected.get(unit);
      if (state?.load !== 'loaded') throw notRestartable(`${unit} isn’t a service on ${server.name}`);
      if (state.active !== 'active' && state.active !== 'reloading')
        throw notRestartable(`${unit} isn’t running on ${server.name}: only running services are restarted`);
    }
    return {
      riskClass: 'execute',
      operations: request.units.map((unit) => ({
        kind: 'command' as const,
        argv: ['systemctl', 'restart', unit],
        why: 'restart' as const,
      })),
      detail: { area: 'restart', units: [...request.units] },
    };
  },
};

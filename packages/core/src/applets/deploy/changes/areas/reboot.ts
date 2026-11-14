import { MONITOR_REBOOT_SIBLINGS_MAX, type ServerChangeRequest } from '@suite/contracts';

import type { AreaModule } from '../area';
import { REBOOT_ARGV } from '../script';
import { readReboot, type RebootRead } from './upkeep-read';

// A reboot (monitor applet design §4.9, MON-33; WP 16.18): `shutdown -r +1`, so it can be cancelled for a minute
// (upkeep-read.ts's cancelReboot). The plan names the services that stop, the Project environments the Server serves,
// the other Servers of those environments (`rebootOneAtATime`), and the kernel it should come back with, which
// {applet.monitor} checks once it is back (servers/reboot.ts). While the shutdown is scheduled, every other change
// refuses `serverLocked` (apply.sh's job_lock). Risk class `provision`.

type RebootRequest = Extract<ServerChangeRequest, { area: 'reboot' }>;

export const reboot: AreaModule<RebootRequest, RebootRead> = {
  reads: () => ({ paths: [], appUser: false, serves: true }),

  inspect: ({ session, signal }) => readReboot(session, signal),

  plan({ inspected, serves }) {
    if (inspected === undefined) throw new Error('A reboot is planned from what inspect read');
    const environments = (serves?.environments ?? []).slice(0, MONITOR_REBOOT_SIBLINGS_MAX);
    const siblings = (serves?.siblings ?? []).slice(0, MONITOR_REBOOT_SIBLINGS_MAX);
    return {
      riskClass: 'provision',
      operations: [{ kind: 'command', argv: [...REBOOT_ARGV], why: 'other' }],
      warnings: siblings.length > 0 ? ['rebootOneAtATime'] : [],
      detail: { area: 'reboot', stops: inspected.stops, environments, siblings, kernel: inspected.kernel },
    };
  },
};

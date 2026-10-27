import { ProvisionTimezoneSchema } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { command, unsafeValue } from '#core/applets/deploy/changes/templates';
import type { ProvisionModule, ProvisionStep } from './module';

// The clock (deploy Phase 3 plan §3.4): the profile's time zone, and NTP on through whichever client the image has
// (timedatectl set-ntp). A one-off: no file of {brand}'s records it, so the check is its only record. A zone the
// Server's tzdata doesn't have is refused before anything is planned (`timezoneUnknown`).

/** systemd calls UTC Etc/UTC; both are one zone. */
export const sameZone = (a: string | null, b: string): boolean =>
  a === b || (a !== null && [a, b].every((zone) => zone === 'UTC' || zone === 'Etc/UTC'));

export const time: ProvisionModule = {
  check({ profile, facts, server }) {
    if (!facts.zoneKnown)
      throw refusal(
        'INVALID_INPUT',
        'timezoneUnknown',
        `${server.name} doesn’t know the time zone ${profile.timezone}`,
        'Choose a zone from the list, such as UTC or Europe/Berlin.',
      );
    return {
      found: `Time zone ${facts.timezone ?? 'unknown'}, NTP ${facts.ntp === true ? 'on' : 'off'}`,
      done: sameZone(facts.timezone, profile.timezone) && facts.ntp === true,
      requests: [{ area: 'provision', step: 'time', timezone: profile.timezone }],
    };
  },
};

export const timeStep: ProvisionStep<'time'> = {
  paths: () => [],
  plan({ request }) {
    if (!ProvisionTimezoneSchema.safeParse(request.timezone).success) throw unsafeValue('timezone');
    return {
      riskClass: 'provision',
      operations: [
        command('other', 'timedatectl', 'set-timezone', request.timezone),
        command('other', 'timedatectl', 'set-ntp', 'true'),
      ],
      serverReaches: ['ntp.ubuntu.com'],
    };
  },
};

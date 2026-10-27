import { brand } from '@suite/brand';
import { ProvisionProfileSchema, type ProvisionProfile } from '@suite/contracts';

import { command, rootFile, unsafeValue } from '#core/applets/deploy/changes/templates';
import { managedBody, PROVISION_PATHS, type ProvisionModule, type ProvisionStep } from './module';

// The profile (deploy Phase 3 plan §3.1, Q12): the last step writes what the run applied to /etc/<exe>/provision.conf,
// the managed header and then the profile as JSON, so the file names what the last complete run applied and a
// teammate's machine fills its form from it (provision/profile.ts reads it back). It holds no secret: names and public
// keys only.

/** The file's body: the profile as JSON, its keys in the contract's order. */
export function profileBody(profile: ProvisionProfile): string {
  const parsed = ProvisionProfileSchema.safeParse(profile);
  if (!parsed.success) throw unsafeValue('profile');
  return `${JSON.stringify(parsed.data, null, 2)}\n`;
}

export const profile: ProvisionModule = {
  paths: () => [PROVISION_PATHS.profile],
  check({ profile: wanted, live }) {
    const body = managedBody(live, PROVISION_PATHS.profile);
    return {
      found: body === null ? 'No profile recorded' : 'A profile is recorded',
      done: body === profileBody(wanted),
      requests: [{ area: 'provision', step: 'profile', profile: wanted }],
    };
  },
};

export const profileStep: ProvisionStep<'profile'> = {
  paths: () => [PROVISION_PATHS.profile],
  plan({ request }) {
    return {
      riskClass: 'write',
      operations: [
        command('other', 'install', '-d', '-m', '0755', '--', `/etc/${brand.executableName}`),
        rootFile(PROVISION_PATHS.profile, profileBody(request.profile)),
      ],
    };
  },
};

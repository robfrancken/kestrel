import {
  PROVISION_UPGRADE_ORIGINS,
  type ProvisionProfile,
  type ProvisionUpgradeOrigin,
} from '@suite/contracts';

import { fillTemplate, rootFile, template, unsafeValue } from '#core/applets/deploy/changes/templates';
import { packagesPlan } from './packages';
import { managedBody, PROVISION_PATHS, type ProvisionModule, type ProvisionStep } from './module';

// Unattended upgrades (deploy Phase 3 plan §3.4, Q11): Ubuntu's own security updates, and the PHP PPA's and
// NodeSource's packages when the profile has them, installed by unattended-upgrades every day. {brand}'s file in
// apt.conf.d sorts after Ubuntu's 20auto-upgrades, so its values win without editing that file.

const ORIGINS: ReadonlySet<string> = new Set(PROVISION_UPGRADE_ORIGINS);

/** The origins a profile's packages come from: the PHP PPA always, NodeSource for its Node. */
export const originsOf = (profile: ProvisionProfile): ProvisionUpgradeOrigin[] => [
  'ondrejPhp',
  ...(profile.node?.source === 'nodesource' ? (['nodesource'] as const) : []),
];

export function upgradesBody(origins: readonly ProvisionUpgradeOrigin[]): string {
  if (!origins.every((origin) => ORIGINS.has(origin))) throw unsafeValue('origins');
  return fillTemplate(
    template('auto-upgrades.conf'),
    {},
    { ondrejPhp: origins.includes('ondrejPhp'), nodesource: origins.includes('nodesource') },
  );
}

export const unattendedUpgrades: ProvisionModule = {
  packages: ['unattended-upgrades'],
  paths: () => [PROVISION_PATHS.autoUpgrades],
  check({ profile, facts, live }) {
    if (!profile.unattendedUpgrades) return null;
    const installed = facts.packages.has('unattended-upgrades');
    const origins = originsOf(profile);
    return {
      found: installed ? 'unattended-upgrades installed' : 'unattended-upgrades isn’t installed',
      done: installed && managedBody(live, PROVISION_PATHS.autoUpgrades) === upgradesBody(origins),
      requests: [{ area: 'provision', step: 'unattendedUpgrades', origins }],
    };
  },
};

export const unattendedUpgradesStep: ProvisionStep<'unattendedUpgrades'> = {
  paths: () => [PROVISION_PATHS.autoUpgrades],
  plan({ request }) {
    const packages = packagesPlan(['unattended-upgrades'], null);
    return {
      ...packages,
      operations: [
        ...packages.operations,
        rootFile(PROVISION_PATHS.autoUpgrades, upgradesBody(request.origins)),
      ],
    };
  },
};

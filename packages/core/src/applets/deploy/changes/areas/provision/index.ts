import { suiteError, type ProvisionStepId, type ProvisionStepRequest } from '@suite/contracts';

import type { AreaModule } from '#core/applets/deploy/changes/area';
import type { ProvisionModules, ProvisionStep, ProvisionSteps } from './module';
import { PACKAGE_MODULES, PACKAGE_STEPS } from './packages';
import { profile, profileStep } from './profile';
import { swap, swapStep } from './swap';
import { time, timeStep } from './time';
import { unattendedUpgrades, unattendedUpgradesStep } from './unattended-upgrades';

// The `provision` area (deploy Phase 3 plan §3.4): one change set per step, planned only as part of a provisioning
// plan (deploy.changes.plan refuses `provisionOnly`), and the modules whose checks decide what a plan applies. Each PR
// that builds a module adds it here: the deploy user and SSH (WP 15.18d); PHP, Composer, Node, the database, Redis
// and the firewall (WP 15.18e). Until then a plan that needs one is UNSUPPORTED.

const STEPS: ProvisionSteps = {
  ...PACKAGE_STEPS,
  swap: swapStep,
  time: timeStep,
  unattendedUpgrades: unattendedUpgradesStep,
  profile: profileStep,
};

export const PROVISION_MODULE_CHECKS: ProvisionModules = {
  ...PACKAGE_MODULES,
  swap,
  time,
  unattendedUpgrades,
  profile,
};

/** The work package that builds each step and module not built yet. */
export const PENDING_WP: Readonly<Record<string, string>> = {
  user: '15.18d',
  ssh: '15.18d',
  php: '15.18e',
  composer: '15.18e',
  nodeSource: '15.18e',
  node: '15.18e',
  database: '15.18e',
  redis: '15.18e',
  firewall: '15.18e',
};

/** The step `request` names; STEPS holds each under its own name, so it takes that request. */
function stepOf(request: ProvisionStepRequest): ProvisionStep<ProvisionStepId> {
  const found = STEPS[request.step];
  if (!found)
    throw suiteError(
      'UNSUPPORTED',
      `Provisioning’s ${request.step} step is not implemented yet (WP ${PENDING_WP[request.step] ?? '15.18'})`,
    );
  return found;
}

export const provision: AreaModule<ProvisionStepRequest> = {
  reads(request) {
    return { paths: stepOf(request).paths(request), appUser: false };
  },
  plan(input) {
    return stepOf(input.request).plan(input);
  },
};

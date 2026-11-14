import { suiteError, type ProvisionStepId, type ProvisionStepRequest } from '@suite/contracts';

import type { AreaModule } from '#core/applets/deploy/changes/area';
import { composer, composerStep } from './composer';
import { monitorAccessModule } from '../monitor-access';
import { firewall } from './firewall';
import type { ProvisionModules, ProvisionRead, ProvisionStep, ProvisionSteps } from './module';
import { node, nodeSourceStep, nodeStep } from './node';
import { PACKAGE_MODULES, PACKAGE_STEPS } from './packages';
import { php } from './php';
import { profile, profileStep } from './profile';
import { database, redis } from './services';
import { ssh, sshStep } from './ssh';
import { swap, swapStep } from './swap';
import { time, timeStep } from './time';
import { unattendedUpgrades, unattendedUpgradesStep } from './unattended-upgrades';
import { user, userStep } from './user';

// The `provision` area (deploy Phase 3 plan §3.4): one change set per step, planned only as part of a provisioning
// plan (deploy.changes.plan refuses `provisionOnly`), and the modules whose checks decide what a plan applies. Each PR
// that built a module added it here. PHP, the database, Redis and the firewall plan Phase 2's own areas' requests; the
// user and ssh steps plan from what the plan read (`inspected`).

const STEPS: ProvisionSteps = {
  ...PACKAGE_STEPS,
  user: userStep,
  ssh: sshStep,
  swap: swapStep,
  time: timeStep,
  unattendedUpgrades: unattendedUpgradesStep,
  profile: profileStep,
  composer: composerStep,
  nodeSource: nodeSourceStep,
  node: nodeStep,
};

export const PROVISION_MODULE_CHECKS: ProvisionModules = {
  ...PACKAGE_MODULES,
  user,
  ssh,
  swap,
  time,
  unattendedUpgrades,
  profile,
  firewall,
  php,
  composer,
  node,
  database,
  redis,
  monitorAccess: monitorAccessModule,
};

/** The step `request` names; STEPS holds each under its own name, so it takes that request. */
function stepOf(request: ProvisionStepRequest): ProvisionStep<ProvisionStepId> {
  const found = STEPS[request.step];
  if (!found)
    throw suiteError('UNSUPPORTED', `Provisioning’s ${request.step} step is not implemented in this version`);
  return found;
}

export const provision: AreaModule<ProvisionStepRequest, ProvisionRead> = {
  reads(request) {
    return { paths: stepOf(request).paths(request), appUser: false };
  },
  plan(input) {
    return stepOf(input.request).plan(input);
  },
};

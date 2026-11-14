import type { ProvisionModuleId } from '@suite/contracts';

import type { ProfileDraft } from './provision';

// A finding's Fix from {applet.monitor} (deploy.openServer's `fix`; monitor applet design §4.14): the Provision form's
// fields the module it names sets. The module's own plan does the rest; nothing is planned or applied here.

/** The profile fields a Fix sets in the Provision form. */
export type FixPatch = Partial<Pick<ProfileDraft, 'unattendedUpgrades' | 'fail2ban'>>;

/** The fields `module`'s Fix sets: the modules the form ticks. The others (ssh, firewall…) run on every plan as they are. */
export function modulePatch(module: ProvisionModuleId): FixPatch {
  switch (module) {
    case 'unattendedUpgrades':
      return { unattendedUpgrades: true };
    case 'fail2ban':
      return { fail2ban: true };
    default:
      return {};
  }
}

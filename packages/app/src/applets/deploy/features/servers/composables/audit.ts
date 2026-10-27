import type { AuditFindingId, AuditSeverity } from '@suite/contracts';

import type { ProfileDraft } from './provision';

// The Audit tab's pure rules (deploy Phase 4 plan §3.3; DEPLOY-40): the Provision form's fields Fix sets for a finding,
// and each severity's tone.

/** The profile fields a finding's fix sets in the Provision form. */
export type FixPatch = Partial<Pick<ProfileDraft, 'rootLogin' | 'unattendedUpgrades' | 'fail2ban'>>;

/**
 * The fields Fix sets for `finding`. The ssh and firewall modules run on every plan as they are, so their fixes set
 * none. Root login turns off, or, when root is the login, takes keys only, which still turns its password off without
 * locking this login out (`rootLoginInUse`).
 */
export function fixPatch(finding: AuditFindingId, loginIsRoot: boolean): FixPatch {
  switch (finding) {
    case 'rootLogin':
      return { rootLogin: loginIsRoot ? 'keys' : 'no' };
    case 'noUnattendedUpgrades':
    case 'securityUpdates':
      return { unattendedUpgrades: true };
    case 'noFail2ban':
      return { fail2ban: true };
    default:
      return {};
  }
}

export const severityTone = (severity: AuditSeverity): 'danger' | 'warning' | 'neutral' =>
  severity === 'high' ? 'danger' : severity === 'medium' ? 'warning' : 'neutral';

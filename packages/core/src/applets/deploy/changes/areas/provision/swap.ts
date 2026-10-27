import { brand } from '@suite/brand';
import { ProvisionSwapMiBSchema } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { command, fillTemplate, rootFile, template, unsafeValue } from '#core/applets/deploy/changes/templates';
import { PROVISION_PATHS, type ProvisionModule, type ProvisionStep } from './module';

// Swap (deploy Phase 3 plan §3.4, Q7): a swap file of the profile's size, only on a Server with no swap at all, so an
// image's or a hand-made one stays. The file is root's, 0600, in {brand}'s own folder under /var/lib; a unit of
// {brand}'s turns it on at boot, so /etc/fstab, which provisioning never edits, stays as it is. btrfs can't hold a
// swap file made this way (`swapUnsupported`).

const exe = brand.executableName;
const UNIT = `${exe}-swap.service`;

export const swap: ProvisionModule = {
  check({ profile, facts, server }) {
    if (profile.swapMiB === 0) return null;
    const active = facts.swapKb > 0;
    if (!active && facts.rootFs === 'btrfs')
      throw refusal(
        'INVALID_INPUT',
        'swapUnsupported',
        `${server.name}’s root filesystem is btrfs, which can’t hold a swap file`,
        'Set the swap size to 0, or add swap from the provider’s console.',
      );
    return {
      found: active ? `${(facts.swapKb / 1024 / 1024).toFixed(1)} GiB of swap is active` : 'No swap',
      done: active,
      requests: [{ area: 'provision', step: 'swap', mib: profile.swapMiB }],
    };
  },
};

export const swapStep: ProvisionStep<'swap'> = {
  paths: () => [PROVISION_PATHS.swapUnit],
  plan({ request }) {
    if (!ProvisionSwapMiBSchema.safeParse(request.mib).success) throw unsafeValue('swapMiB');
    const file = PROVISION_PATHS.swapFile;
    return {
      riskClass: 'provision',
      operations: [
        rootFile(PROVISION_PATHS.swapUnit, fillTemplate(template('swap.service'), { file })),
        command('other', 'install', '-d', '-m', '0755', '--', `/var/lib/${exe}`),
        command('other', 'install', '-m', '0600', '--', '/dev/null', file),
        command('other', 'fallocate', '-l', `${request.mib}MiB`, '--', file),
        command('other', 'mkswap', '--', file),
        command('other', 'systemctl', 'daemon-reload'),
        command('enable', 'systemctl', 'enable', '--now', UNIT),
      ],
    };
  },
};

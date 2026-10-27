import type { ProvisionModuleId } from '@suite/contracts';

import type { AreaPlan } from '#core/applets/deploy/changes/area';
import { command } from '#core/applets/deploy/changes/templates';
import { ARCHIVE, plural, step, type ModuleInput, type ProvisionModule, type ProvisionStep } from './module';

// Provisioning's package modules (deploy Phase 3 plan §3.4): the base tools, nginx, Supervisor, certbot and fail2ban,
// each from Ubuntu's archive, with its unit enabled and started where it has one. The package list is always the whole
// set (§2 choice 4), so a plan doesn't depend on which module installed a shared package; a revert never uninstalls
// (`packagesStay`). nginx keeps its default site, and fail2ban Debian's default `sshd` jail.

type PackageStep = 'base' | 'nginx' | 'supervisor' | 'certbot' | 'fail2ban';

export const BASE_PACKAGES = [
  'curl',
  'git',
  'unzip',
  'acl',
  'ca-certificates',
  'ufw',
  'software-properties-common',
] as const;

/** One step's packages, then its unit enabled and started. */
export function packagesPlan(install: readonly string[], unit: string | null): AreaPlan {
  return {
    riskClass: 'provision',
    operations: [
      { kind: 'packages', install: [...install], remove: [], sources: [] },
      ...(unit === null ? [] : [command('enable', 'systemctl', 'enable', '--now', unit)]),
    ],
    warnings: ['packagesStay'],
    serverReaches: ARCHIVE,
  };
}

const packagesStep = <S extends PackageStep>(
  install: readonly string[],
  unit: string | null,
): ProvisionStep<S> => ({ paths: () => [], plan: () => packagesPlan(install, unit) });

/**
 * A package module: `done` once its package is installed and, for one with a unit, the unit `wanted` (enabled for a
 * service the next boot needs, active for fail2ban); null when `on` says the profile turns it off.
 */
function packageModule(
  id: Exclude<PackageStep, 'base'>,
  pkg: string,
  unit: { name: string; wanted: 'enabled' | 'active' } | null,
  on: (input: ModuleInput) => boolean = () => true,
): ProvisionModule {
  return {
    packages: [pkg],
    units: unit === null ? [] : [unit.name],
    check(input) {
      if (!on(input)) return null;
      const installed = input.facts.packages.has(pkg);
      const state = unit === null ? undefined : input.facts.units.get(unit.name);
      const running = unit === null || state?.[unit.wanted] === true;
      return {
        found: !installed
          ? `${pkg} isn’t installed`
          : running
            ? `${pkg} installed`
            : `${pkg} installed, not ${unit?.wanted}`,
        done: installed && running,
        requests: [step({ step: id })],
      };
    },
  };
}

export const base: ProvisionModule = {
  packages: BASE_PACKAGES,
  check({ facts }) {
    const missing = BASE_PACKAGES.filter((name) => !facts.packages.has(name));
    return {
      found: `${BASE_PACKAGES.length - missing.length} of ${plural(BASE_PACKAGES.length, 'package')} installed`,
      done: missing.length === 0,
      requests: [step({ step: 'base' })],
    };
  },
};

export const nginx = packageModule('nginx', 'nginx', { name: 'nginx', wanted: 'enabled' });
export const supervisor = packageModule('supervisor', 'supervisor', {
  name: 'supervisor',
  wanted: 'enabled',
});
export const certbot = packageModule('certbot', 'certbot', null);
export const fail2ban = packageModule(
  'fail2ban',
  'fail2ban',
  { name: 'fail2ban', wanted: 'active' },
  ({ profile }) => profile.fail2ban,
);

export const PACKAGE_MODULES: Partial<Record<ProvisionModuleId, ProvisionModule>> = {
  base,
  nginx,
  supervisor,
  certbot,
  fail2ban,
};

export const PACKAGE_STEPS = {
  base: packagesStep<'base'>(BASE_PACKAGES, null),
  nginx: packagesStep<'nginx'>(['nginx'], 'nginx'),
  supervisor: packagesStep<'supervisor'>(['supervisor'], 'supervisor'),
  certbot: packagesStep<'certbot'>(['certbot'], null),
  fail2ban: packagesStep<'fail2ban'>(['fail2ban'], 'fail2ban'),
};

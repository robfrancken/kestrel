import { withBrand } from '@suite/brand';
import type { ProvisionRootLogin } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { command, fillTemplate, rootFile, template } from '#core/applets/deploy/changes/templates';
import { managedBody, PROVISION_PATHS, type ProvisionModule, type ProvisionStep } from './module';
import { readOf, sshdGuard } from './sshd';

// SSH hardening (deploy Phase 3 plan §3.4, §3.5, Q2, Q6; review focus 1 and 2): password and keyboard-interactive login
// off for every user, and root by key only (`prohibit-password`) or not at all. The drop-in is named to sort before
// cloud-init's 50-cloud-init.conf, since sshd keeps the first value it reads, and the job checks with `sshd -T` that the
// values are the effective ones for every kept login before it reloads (`sshdOverridden` otherwise). sshd_config and
// cloud-init's file stay as they are. The change set reloads sshd behind the sshd guard.

const { hardening } = PROVISION_PATHS;

const permitRootLogin = (rootLogin: ProvisionRootLogin): string =>
  rootLogin === 'keys' ? 'prohibit-password' : 'no';

export const hardeningBody = (rootLogin: ProvisionRootLogin): string =>
  fillTemplate(template('sshd-hardening.conf'), { permitRootLogin: permitRootLogin(rootLogin) });

/** The `sshd -T` lines every kept login must get. */
const expected = (rootLogin: ProvisionRootLogin): string[] => [
  'passwordauthentication no',
  'kbdinteractiveauthentication no',
  `permitrootlogin ${permitRootLogin(rootLogin)}`,
];

/** Whether `sshd -T` gives `value`; older sshd prints `without-password` for `prohibit-password`. */
const gives = (
  settings: ReadonlyMap<string, string> | undefined,
  keyword: string,
  value: string,
): boolean => {
  const found = settings?.get(keyword);
  return found === value || (value === 'prohibit-password' && found === 'without-password');
};

/** `Password login off, root login by key only`, from the provisioning login's settings. */
function foundOf(settings: ReadonlyMap<string, string> | undefined): string {
  const password = settings?.get('passwordauthentication');
  const keyboard = settings?.get('kbdinteractiveauthentication');
  const root = settings?.get('permitrootlogin');
  const login =
    password === undefined || keyboard === undefined
      ? 'unknown'
      : password === 'no' && keyboard === 'no'
        ? 'off'
        : 'on';
  const rootLogin =
    root === undefined
      ? 'unknown'
      : root === 'prohibit-password' || root === 'without-password'
        ? 'by key only'
        : root === 'no'
          ? 'off'
          : root;
  return `Password login ${login}, root login ${rootLogin}`;
}

export const ssh: ProvisionModule = {
  paths: () => [hardening],
  check({ profile, facts, live, server }) {
    const logins = [server.user, profile.deployUser];
    const effective = logins.every((login) =>
      expected(profile.rootLogin).every((line) => {
        const [keyword = '', value = ''] = line.split(' ');
        return gives(facts.sshd.get(login), keyword, value);
      }),
    );
    return {
      found: foundOf(facts.sshd.get(server.user)),
      done: effective && managedBody(live, hardening) === hardeningBody(profile.rootLogin),
      requests: [{ area: 'provision', step: 'ssh', user: profile.deployUser, rootLogin: profile.rootLogin }],
    };
  },
};

export const sshStep: ProvisionStep<'ssh'> = {
  paths: () => [hardening],
  plan({ request, server, live, inspected }) {
    const read = readOf(inspected, 'ssh');
    const body = hardeningBody(request.rootLogin);
    if (managedBody(live, hardening) === body) {
      // In place but not in effect: a file sshd reads first, or a Match block, keeps password login on (review of #338).
      for (const login of [server.user, request.user])
        for (const line of expected(request.rootLogin)) {
          const [keyword = '', value = ''] = line.split(' ');
          const settings = read.sshd.get(login);
          if (!gives(settings, keyword, value))
            throw refusal(
              'INVALID_INPUT',
              'sshdOverridden',
              withBrand(
                `"${keyword} ${settings?.get(keyword) ?? 'unknown'}" is what sshd gives ${login} on ${server.name}, though {brand}’s drop-in sets "${line}": a file sshd reads first, or a Match block, overrides it`,
              ),
              'Look at sshd -T -C user=<user> on the Server, and at the files in /etc/ssh/sshd_config.d.',
            );
        }
      return { riskClass: 'provision', operations: [] };
    }
    return {
      riskClass: 'provision',
      operations: [
        rootFile(hardening, body),
        command('validate', 'sshd', '-t'),
        command('reload', 'systemctl', 'reload', 'ssh'),
      ],
      guard: sshdGuard(server, request.user, read.connection, expected(request.rootLogin)),
    };
  },
};

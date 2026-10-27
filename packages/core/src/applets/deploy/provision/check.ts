import {
  PROVISION_WARNINGS,
  suiteError,
  type DeployServerReason,
  type ProvisionCheck,
  type ProvisionPrecondition,
  type ProvisionWarning,
  type Server,
  type ServerProbe,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { ADMIN_GROUPS, probeServer } from '#core/servers/probe';
import type { OriginPort } from '#core/services';
import type { ProvisionRead } from '../changes/areas/provision/module';
import { PROVISION_PATHS } from '../changes/areas/provision/module';
import { linkedEnvironments, type EnvironmentDeps } from '../changes/environments';
import { parseSshConnection } from '../changes/guard';
import { readServer } from '../changes/read';
import type { RootPrivilege } from '../jobs/privilege';
import { sudoRequiredHint } from '../jobs/privilege';
import { newMarker, withSession } from '../remote';
import { readFacts } from './facts';
import { loginKeys, readLoginKeys, suggestedKeys } from './keys';
import { recordedProfile, suggestedProfile } from './profile';

// deploy.provision.check (deploy Phase 3 plan §3.1): read-only, over one session. The preconditions (Ubuntu 24.04 or
// 26.04, systemd, apt, root or passwordless sudo, and a login that isn't by password, since hardening turns password
// login off), the provisioning login's public keys with their fingerprints, the profile the Server records, the facts
// the form shows, and a suggested profile. deploy.provision.plan refuses on the same preconditions.

export interface ProvisionCheckDeps extends EnvironmentDeps {
  /** A connected session to the Server; the caller closes it. */
  open(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<SshSession>;
}

/** The refusal each failed precondition gives deploy.provision.plan. */
export const PRECONDITION_REASONS: Record<ProvisionPrecondition['id'], DeployServerReason> = {
  os: 'unsupportedOs',
  systemd: 'noSystemd',
  apt: 'noApt',
  privilege: 'sudoRequired',
  login: 'keyLoginRequired',
};

/** The releases provisioning supports: Ubuntu's two LTS releases since deploy Phase 3 (§1.2 item 14). */
export const isProvisionable = (probe: Pick<ServerProbe, 'os'>): boolean =>
  probe.os?.id === 'ubuntu' && (probe.os.version === '24.04' || probe.os.version === '26.04');

/** The privilege provisioning runs with, or null without root or passwordless sudo. */
export const rootOf = (probe: Pick<ServerProbe, 'privilege'>): RootPrivilege | null =>
  probe.privilege === 'root' || probe.privilege === 'sudo' ? probe.privilege : null;

export function preconditionsOf(
  server: Server,
  probe: ServerProbe,
  read: Pick<ProvisionRead, 'systemd' | 'apt'>,
): ProvisionPrecondition[] {
  const item = (id: ProvisionPrecondition['id'], ok: boolean, detail: string, hint: string) => ({
    id,
    status: ok ? ('ok' as const) : ('fail' as const),
    detail: detail.slice(0, 512),
    hint: ok ? null : hint.slice(0, 512),
  });
  const keyLogin = server.auth !== 'password' && server.auth !== 'keyboardInteractive';
  const privilege = {
    root: `${server.user} is root`,
    sudo: `${server.user} has passwordless sudo`,
  }[probe.privilege as RootPrivilege];
  return [
    item(
      'os',
      isProvisionable(probe),
      probe.os?.pretty || 'An unknown system',
      'Provisioning needs Ubuntu 24.04 or 26.04 LTS.',
    ),
    item(
      'systemd',
      read.systemd,
      read.systemd ? 'systemd is running' : 'systemd isn’t running',
      'Provisioning needs systemd.',
    ),
    item(
      'apt',
      read.apt,
      read.apt ? 'apt-get is installed' : 'apt-get isn’t installed',
      'Provisioning needs apt.',
    ),
    item(
      'privilege',
      rootOf(probe) !== null,
      privilege ?? `${server.user} can’t run commands as root without a password`,
      sudoRequiredHint(server.user),
    ),
    item(
      'login',
      keyLogin,
      keyLogin ? `${server.user} logs in with a key` : `${server.user} logs in with a password`,
      'Password login turns off. Log in with a key first.',
    ),
  ];
}

/** The deploy user can become root: it is in an admin group, or sudo lets it run anything without a password. */
export function deployUserSudo(read: Pick<ProvisionRead, 'users'>, user: string): boolean {
  const found = read.users.get(user);
  return found !== undefined && (found.nopasswd || found.groups.some((group) => ADMIN_GROUPS.has(group)));
}

/** `found`'s warnings in the contract's order. */
export const warningsIn = (found: ReadonlySet<ProvisionWarning>): ProvisionWarning[] =>
  PROVISION_WARNINGS.filter((warning) => found.has(warning));

export function createProvisionCheck(
  deps: ProvisionCheckDeps,
): (serverId: string, origin: OriginPort, signal?: AbortSignal) => Promise<ProvisionCheck> {
  return async (serverId, origin, signal) => {
    const server = deps.store.servers.get(serverId);
    if (!server) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
    const linkedPhp = (await linkedEnvironments(deps, server)).flatMap(({ linked }) => {
      const php = linked?.settings.site?.php ?? linked?.section.recipe.php;
      return typeof php === 'string' ? [php] : [];
    });
    return withSession(
      () => deps.open(serverId, origin, signal),
      async (session) => {
        const probe = await probeServer(session, signal);
        const root = rootOf(probe);
        const files = await readServer(
          session,
          { root, paths: [PROVISION_PATHS.profile], managed: false, owners: [] },
          signal,
        );
        const recorded = recordedProfile(files.files.get(PROVISION_PATHS.profile));
        const user = recorded.profile?.deployUser ?? 'deploy';
        const read = await readFacts(
          session,
          { root, users: [user], sshdLogins: [], timezone: null, packages: [], units: [] },
          newMarker(),
          signal,
        );
        const keys = loginKeys(await readLoginKeys(session, newMarker(), signal));
        const warnings = new Set<ProvisionWarning>();
        if (deployUserSudo(read, user)) warnings.add('deployUserSudo');
        if (read.sshdMatch) warnings.add('sshdMatchBlocks');
        if (recorded.unreadable) warnings.add('profileUnreadable');
        return {
          serverId,
          preconditions: preconditionsOf(server, probe, read),
          loginKeys: keys,
          profile: recorded.profile,
          suggested: suggestedProfile({ server, probe, linkedPhp, keys: suggestedKeys(keys) }),
          facts: {
            memoryKb: probe.memory.totalKb,
            swapKb: read.swapKb,
            rootFs: read.rootFs,
            timezone: read.timezone,
            ntp: read.ntp,
            sshPort: read.connection === null ? null : (parseSshConnection(read.connection)?.port ?? null),
          },
          warnings: warningsIn(warnings),
        };
      },
    );
  };
}

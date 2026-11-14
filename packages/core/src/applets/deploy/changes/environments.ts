import {
  isSameMachine,
  suiteError,
  type Project,
  type Server,
  type ServerChangeWarning,
} from '@suite/contracts';

import type { ProjectsService } from '#core/projects/service';
import type { AppStore } from '#core/store/types';
import type { RootPrivilege } from '../jobs/privilege';
import { readRecipe } from '../recipe';
import { refusal } from '../refusals';
import type { LinkedEnvironment, ServerServes } from './area';
import { UNIX_NAME, unsafeValue } from './templates';

// The Project environments a Server serves (deploy Phase 2 plan §2 choice 11, §3.3): those linked to it, or to another
// saved record of the same machine (deploy Phase 3 plan §3.6: the deploy user's record and the provisioning login's),
// with a recipe entry, and the user their app runs as, the owner of the deploy path on the Server.

export interface EnvironmentDeps {
  store: Pick<AppStore, 'projects' | 'projectLinks' | 'servers'>;
  projects: Pick<ProjectsService, 'get'>;
}

/** A linked environment as the Server page lists it; `linked` is null without a recipe entry. */
export interface ListedEnvironment {
  projectId: string;
  environmentKey: string;
  projectName: string;
  linked: LinkedEnvironment | null;
}

/** The links to the Server and to every other saved record of the same machine (isSameMachine), each once. */
export function machineLinks(
  deps: EnvironmentDeps,
  server: Server,
): { projectId: string; environmentKey: string }[] {
  const records = [
    server,
    ...deps.store.servers.list().filter((o) => o.id !== server.id && isSameMachine(server, o)),
  ];
  const seen = new Set<string>();
  return records
    .flatMap((record) => deps.store.projectLinks.forTarget('shared', 'server', record.id))
    .filter((link) => {
      const key = `${link.projectId}\u0000${link.environmentKey}`;
      return !seen.has(key) && seen.add(key);
    });
}

/**
 * The environments the machine serves (machineLinks), and the other Servers linked to them, each once: never a record
 * of this machine (monitor applet design §4.9: reboot those one at a time).
 */
export function machineServes(deps: EnvironmentDeps, server: Server): ServerServes {
  const environments = machineLinks(deps, server).map(({ projectId, environmentKey }) => ({
    projectId,
    environmentKey,
  }));
  const siblings = new Map<string, string>();
  for (const { projectId, environmentKey } of environments)
    for (const link of deps.store.projectLinks.forProject(projectId, environmentKey)) {
      if (link.applet !== 'shared' || link.kind !== 'server' || siblings.has(link.targetId)) continue;
      const other = deps.store.servers.get(link.targetId);
      if (other && other.id !== server.id && !isSameMachine(server, other))
        siblings.set(other.id, other.name);
    }
  return { environments, siblings: [...siblings].map(([serverId, name]) => ({ serverId, name })) };
}

/** The Project environment, linked to this Server or to a record of the same machine, with its recipe entry. */
export async function linkedEnvironment(
  deps: EnvironmentDeps,
  server: Server,
  projectId: string,
  environmentKey: string,
): Promise<LinkedEnvironment> {
  const linked = machineLinks(deps, server).some(
    (link) => link.projectId === projectId && link.environmentKey === environmentKey,
  );
  if (!linked) throw refusal('NOT_FOUND', 'notLinked', `${server.name} isn’t linked to that environment`);
  const project = await deps.projects.get(projectId);
  const environment = project.environments.find((e) => e.key === environmentKey);
  if (!environment)
    throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
  const read = await readRecipe(deps.store, project);
  if (read.state !== 'ok')
    throw refusal(
      'DEPLOY_TARGET_INVALID',
      read.state === 'absent' ? 'noRecipe' : 'invalidRecipe',
      `${project.name} has no valid deploy recipe`,
    );
  const settings = read.section.environments[environmentKey];
  if (!settings)
    throw refusal('DEPLOY_TARGET_INVALID', 'noSettings', `The recipe has no entry for ${environment.name}`);
  return { project, environment, settings, section: read.section };
}

/** Every environment linked to the Server whose Project this machine has, in link order. */
export async function linkedEnvironments(
  deps: EnvironmentDeps,
  server: Server,
): Promise<ListedEnvironment[]> {
  const found: ListedEnvironment[] = [];
  for (const link of machineLinks(deps, server)) {
    let project: Project;
    try {
      project = await deps.projects.get(link.projectId);
    } catch {
      continue; // a Project this machine no longer has
    }
    const linked = await linkedEnvironment(deps, server, link.projectId, link.environmentKey).catch(
      () => null,
    );
    found.push({
      projectId: project.id,
      environmentKey: link.environmentKey,
      projectName: project.name,
      linked,
    });
  }
  return found;
}

/** A deploy path's owner the app may run as: there, not root, and a plain user name. */
export const isAppUser = (owner: string | null | undefined): owner is string =>
  owner !== null && owner !== undefined && owner !== 'root' && UNIX_NAME.test(owner);

/**
 * §3.3: the app, its pool, workers and cron run as the deploy path's owner (`owner`, read on the Server), never root.
 * When that user can run anything as root without a password (the SSH user with passwordless sudo, or an owner sudo
 * says NOPASSWD for, as a cloud image's `ubuntu` while connected as root), the change set warns `appUserSudo`.
 */
export function appUserOf(
  owner: string | null,
  ownerSudo: boolean,
  server: Server,
  environment: LinkedEnvironment,
  privilege: RootPrivilege,
): { user: string; warning: ServerChangeWarning | null } {
  const { path } = environment.settings;
  if (owner === null)
    throw suiteError('TOOL_FAILED', `${path} isn’t on ${server.name}`, {
      hint: 'Deploy once first: the app runs as the owner of its deploy path.',
    });
  if (owner === 'root')
    throw refusal(
      'INVALID_INPUT',
      'appUserRoot',
      `${path} on ${server.name} belongs to root: the app, its workers and cron never run as root`,
      'Give the deploy path to the user the app should run as (chown -R), then try again.',
    );
  if (!isAppUser(owner)) throw unsafeValue('appUser');
  const sudo = ownerSudo || (owner === server.user && privilege === 'sudo');
  return { user: owner, warning: sudo ? 'appUserSudo' : null };
}

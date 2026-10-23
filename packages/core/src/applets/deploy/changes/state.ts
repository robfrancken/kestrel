import type { ManagedFile, Server, ServerManagedState, ServerProbe } from '@suite/contracts';

import type { AreaModules, PlannedFile } from './area';
import { driftOf } from './drift';
import { isAppUser, type ListedEnvironment } from './environments';
import { parseManaged, type HeaderLabel } from './header';
import type { ServerRead } from './read';
import { isManagedPath, managedArea } from './templates';

// deploy.servers.state (deploy Phase 2 plan §3.2): every file at a managed path with its drift. A file's header says
// whether it was hand-edited, with no Project needed; what each linked environment's project file renders there says
// whether it is out of date or missing. An environment renders only when its deploy path is on the Server with an
// owner the app may run as. Each area's own section (sites, workers, cron, the firewall) lands with its module (PRs 10
// to 13); the certificates are certbot's list, read as root (PR 11).

/** The deploy paths whose owners the state reads: none until an area renders what environments expect. */
export function ownersToRead(environments: readonly ListedEnvironment[], areas: AreaModules): string[] {
  if (!Object.values(areas).some((module) => module.expected !== undefined)) return [];
  return [...new Set(environments.flatMap((e) => (e.linked ? [e.linked.settings.path] : [])))];
}

/** What each linked environment expects, by path. */
function expectedFiles(
  input: Pick<StateInput, 'read' | 'environments' | 'areas' | 'server' | 'probe'>,
): Map<string, { body: string | null; label: HeaderLabel }> {
  const expected = new Map<string, { body: string | null; label: HeaderLabel }>();
  for (const { linked } of input.environments) {
    const appUser = linked ? input.read.owners.get(linked.settings.path) : null;
    if (!linked || !isAppUser(appUser)) continue;
    const label = { project: linked.project.name, environmentKey: linked.environment.key };
    for (const module of Object.values(input.areas)) {
      let files: PlannedFile[] = [];
      try {
        files =
          module.expected?.({
            server: input.server,
            probe: input.probe,
            environment: linked,
            appUser,
            certificates: input.read.certificates,
            live: input.read.files,
            appHome: input.read.homes.get(linked.settings.path) ?? null,
          }) ?? [];
      } catch {
        // A value its files can't hold: the page shows what is there, and Review changes says why.
      }
      for (const file of files)
        if (isManagedPath(file.path)) expected.set(file.path, { body: file.body, label });
    }
  }
  return expected;
}

export interface StateInput {
  read: ServerRead;
  environments: readonly ListedEnvironment[];
  areas: AreaModules;
  server: Server;
  probe: ServerProbe;
}

export function managedState(input: StateInput): ServerManagedState {
  const { read } = input;
  const expected = expectedFiles(input);
  const files: ManagedFile[] = [];
  for (const path of [...new Set([...read.files.keys(), ...expected.keys()])].sort()) {
    const area = managedArea(path);
    if (area === null) continue;
    const live = read.files.get(path) ?? { kind: 'absent' };
    const wanted = expected.get(path);
    if (live.kind === 'absent' && (wanted === undefined || wanted.body === null)) continue;
    const text = live.kind === 'file' ? live.text : null;
    // A link or a file it can't read is someone else's: shown, never written.
    const drift = live.kind === 'file' || live.kind === 'absent' ? driftOf(text, wanted?.body) : 'foreign';
    const label = text === null ? (wanted?.label ?? null) : (parseManaged(text)?.label ?? null);
    files.push({
      path,
      area,
      drift,
      projectLabel: label?.project ?? null,
      environmentKey: label?.environmentKey ?? null,
    });
  }
  return {
    files,
    sites: [],
    workers: [],
    cron: [],
    firewall: null,
    certificates: read.certificates,
    environments: input.environments.map(({ projectId, environmentKey, projectName }) => ({
      projectId,
      environmentKey,
      projectName,
    })),
  };
}

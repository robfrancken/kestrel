import type { DeployCiProvider, DeployCiState, Server } from '@suite/contracts';

import type { OriginPort } from '#core/services';
import { withSession } from '#core/servers/remote';
import { refusal } from '../refusals';
import { buildCiScript, buildCiStageScript } from '../runner/script';
import type { UsableTarget } from '../targets';
import type { DeployCiDeps } from './ci';
import { fingerprintOf } from './keys';
import { readCi, readCiJump, type CiRead } from './remote';
import { workflowText, type CiRoute } from './render';
import { blocked, jumpsOf, loginKey, loginOf, type CiJump } from './routes';

// What push-to-deploy finds on an environment and renders for it (deploy Phase 4 plan §3.6; 2.69.0): each Server's
// and each jump host login's read, in that login's own session, the scripts the recipe gives, and the workflow that
// reaches every Server along its route with every host's keys pinned.

/** The ed25519 key's blob in a key line, as it was found; null when it has none. */
export const blobOf = (line: string): string | null =>
  / ssh-ed25519 ([A-Za-z0-9+/]+={0,2})(?: |$)/.exec(line)?.[1] ?? null;

/** The fingerprint of the key the Server has for the environment: its own line's, else the first that names it. */
export function installedFingerprint(read: CiRead): string | null {
  const found = read.keyLine ?? read.keyLines[0] ?? null;
  const blob = found === null ? null : blobOf(found);
  return blob === null ? null : fingerprintOf(blob);
}

/** The recipe the CI deploys: the releases strategy, fetched on the Server. */
function ciRecipe(target: UsableTarget) {
  const { strategy, repository, uploadFrom, ...rest } = target.recipe;
  if (strategy !== 'releases' || repository === null || uploadFrom !== undefined)
    throw refusal(
      'INVALID_INPUT',
      'noReleases',
      `Push-to-deploy deploys releases the Server fetches, and ${target.environment.name}’s recipe ${strategy === 'releases' ? 'uploads its code' : 'uses the script strategy'}`,
      'Use the releases strategy with a repository the Server fetches from.',
    );
  return { ...rest, repository };
}

/** The forced command's script on each Server: one deploys whole, several go stage by stage (the first migrates). */
export function scriptsOf(target: UsableTarget): string[] {
  const input = {
    path: target.settings.path,
    environmentKey: target.environment.key,
    branch: target.branch,
    recipe: ciRecipe(target),
  };
  if (target.servers.length === 1) return [buildCiScript(input)];
  return target.servers.map((_, i) => buildCiStageScript({ ...input, migrate: i === 0 }));
}

/** What the environment has on its Servers and jump hosts: each read in its own login's session. */
export interface Reads {
  servers: { server: Server; read: CiRead }[];
  jumps: { jump: CiJump; read: CiRead }[];
}

/** Each Server's route as the CI takes it, with every host's keys to pin; direct while a hop can't be taken. */
function routesOf(reads: Reads): CiRoute[] {
  const jumps = new Map(reads.jumps.map(({ jump, read }) => [loginKey(jump), read.hostKeys]));
  const all = reads.servers.map(({ server }) => server);
  return reads.servers.map(({ server, read }) => ({
    host: server.host,
    port: server.port,
    user: server.user,
    hostKeys: read.hostKeys,
    hops: blocked(all)
      ? []
      : server.jumpHosts.map((hop) => {
          const login = loginOf(hop)!;
          return { ...login, hostKeys: jumps.get(loginKey(login)) ?? [] };
        }),
  }));
}

export const workflowOf = (target: UsableTarget, provider: DeployCiProvider, reads: Reads): string =>
  workflowText({
    provider,
    environmentKey: target.environment.key,
    branch: target.branch,
    servers: routesOf(reads),
  });

/** A Server's or a jump host login's state: its own line exactly, else stale; none with no line for the environment. */
export const stateOf = (read: CiRead, current: boolean): DeployCiState =>
  read.keyLines.length === 0 ? 'none' : read.keyLine !== null && current ? 'installed' : 'stale';

/** Every Server's and jump host login's read, one session at a time, so each prompt is asked alone. */
export async function readAll(
  deps: Pick<DeployCiDeps, 'open' | 'openHop'>,
  servers: Server[],
  environmentKey: string,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<Reads> {
  const reads: Reads = { servers: [], jumps: [] };
  for (const server of servers)
    reads.servers.push({
      server,
      read: await withSession(
        () => deps.open(server.id, origin, signal),
        (session) => readCi(session, environmentKey, signal),
      ),
    });
  for (const jump of jumpsOf(servers))
    reads.jumps.push({
      jump,
      read: await withSession(
        () => deps.openHop(jump.via.serverId, jump.via.hop, origin, signal),
        (session) => readCiJump(session, environmentKey, signal),
      ),
    });
  return reads;
}

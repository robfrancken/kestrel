import type { Server, SshHop } from '@suite/contracts';

import type { CiEnd } from './render';

// The jump host logins on the routes of an environment's Servers, as push-to-deploy's CI takes them (2.69.0; brief
// 2026-11-14, B3): ProxyJump through each Server's saved hops, in order. Each login gets one line for the environment,
// so a login in front of several Servers is listed once, its line opening a tunnel to each host it leads to, by the
// name the CI sends (permitopen compares names, not addresses). A hop saved by its ssh config name alone, without the
// host and login the CI needs, is one it can't take: the CI has no ssh config but the one {brand} writes.

/** A login the CI signs in as. */
export interface CiLogin extends CiEnd {
  user: string;
}

/** A jump host login: the hop to open a session to it through, and the hosts it leads to. */
export interface CiJump extends CiLogin {
  via: { serverId: string; hop: number };
  ends: CiEnd[];
}

/** The hop as the CI signs in to it: its host and login, and its port unless an alias may set another. */
export function loginOf(hop: SshHop): CiLogin | null {
  if (hop.host === null || hop.user === null || (hop.port === null && hop.alias !== null)) return null;
  return { host: hop.host, port: hop.port ?? 22, user: hop.user };
}

/** Whether a Server's route has a hop the CI can't take (`ciNeedsDirectSsh`). */
export const blocked = (servers: readonly Server[]): boolean =>
  servers.some((server) => server.jumpHosts.some((hop) => loginOf(hop) === null));

/** One machine's login, whatever case its host is written in. */
export const loginKey = (login: CiLogin): string => `${login.user}@${login.host.toLowerCase()}:${login.port}`;

/** Every jump host login on the Servers' routes, in route order, each once; none when a route can't be taken. */
export function jumpsOf(servers: readonly Server[]): CiJump[] {
  if (blocked(servers)) return [];
  const jumps = new Map<string, CiJump>();
  for (const server of servers)
    server.jumpHosts.forEach((hop, i) => {
      const login = loginOf(hop)!;
      const after = server.jumpHosts[i + 1];
      const next: CiEnd = after === undefined ? { host: server.host, port: server.port } : loginOf(after)!;
      const jump = jumps.get(loginKey(login)) ?? { ...login, via: { serverId: server.id, hop: i }, ends: [] };
      if (!jump.ends.some((end) => end.host === next.host && end.port === next.port))
        jump.ends.push({ host: next.host, port: next.port });
      jumps.set(loginKey(login), jump);
    });
  return [...jumps.values()];
}

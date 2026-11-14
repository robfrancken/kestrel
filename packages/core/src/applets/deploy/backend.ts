import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { SshSession } from '@suite/ssh';

import type { ServerLogin, ServersService } from '#core/servers/service';
import type { OriginPort } from '#core/services';
import { createDeployRunner } from './runner/runner';
import { buildStageScript } from './runner/script';
import type { DeployRunner, StageInput, StageScript } from './runner/types';

// Everything the deploy service asks of a Server (deploy applet design §3.1): an SSH session through `servers.open`
// (jump hosts, host keys and the Server's secrets as every applet's; the Network ledger lists it under `deploy`), WP
// 15.2's runner and its stage script builder. Tests swap the three for a fake server (test/deploy/test-server.ts), as
// the accounts service's tests swap github.com for the fake GitHub.

export interface DeployBackend {
  /** A connected session to the Server, or as another of its users by key (servers.open's `login`); the caller closes it. */
  open(serverId: string, origin: OriginPort, signal?: AbortSignal, login?: ServerLogin): Promise<SshSession>;
  /** A session that ends at the Server's jump host `hop`, as that hop's own login (servers.openHop, 2.69.0). */
  openHop(serverId: string, hop: number, origin: OriginPort, signal?: AbortSignal): Promise<SshSession>;
  runner: DeployRunner;
  script(input: StageInput): StageScript;
}

let testBackend: DeployBackend | null = null;

/**
 * Tests outside Electron only: deploy services created from now on reach `backend` instead of real Servers. Null
 * switches it off.
 */
export function useTestDeployBackend(backend: DeployBackend | null): void {
  testBackend = backend;
}

export function deployBackend(servers: Pick<ServersService, 'open' | 'openHop'>): DeployBackend {
  return (
    testBackend ?? {
      open: (serverId, origin, signal, login) => servers.open(serverId, origin, signal, 'deploy', login),
      openHop: (serverId, hop, origin, signal) => servers.openHop(serverId, hop, origin, signal, 'deploy'),
      runner: createDeployRunner(),
      script: buildStageScript,
    }
  );
}

const NAME_MAX = 100;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;

/** `name` under `[user]` in a git config file's text, or null. */
function gitUserName(text: string): string | null {
  let inUser = false;
  let name: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const section = /^\[\s*([A-Za-z0-9.-]+)\s*\]/.exec(line);
    if (section) inUser = section[1]?.toLowerCase() === 'user';
    else if (inUser) {
      const found = /^name\s*=\s*(.*)$/i.exec(line);
      if (found?.[1] !== undefined) name = found[1].replace(/^"(.*)"$/, '$1');
    }
  }
  return name;
}

/**
 * Who deploys from this machine (D12): git's `user.name` from the user's global git config, else the OS user name. It
 * goes into the server's history and lock, which the team reads.
 */
export function deployer(): string {
  const home = os.homedir();
  const files = [
    path.join(process.env['XDG_CONFIG_HOME'] ?? path.join(home, '.config'), 'git', 'config'),
    path.join(home, '.gitconfig'),
  ];
  let name: string | null = null;
  for (const file of files) {
    try {
      name = gitUserName(readFileSync(file, 'utf8')) ?? name;
    } catch {
      // No such file: the next one, or the OS user name.
    }
  }
  if (name === null || name.trim() === '') {
    try {
      name = os.userInfo().username;
    } catch {
      name = 'unknown';
    }
  }
  return Array.from(name.replace(CONTROL, ' ').trim()).slice(0, NAME_MAX).join('') || 'unknown';
}

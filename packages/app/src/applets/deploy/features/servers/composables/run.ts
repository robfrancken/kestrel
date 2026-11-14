import {
  isSameMachine,
  type ProvisionRun,
  type ProvisionRunModuleState,
  type ProvisionRunState,
  type Server,
  type ServerDraft,
} from '@suite/contracts';

import type { Tone } from './view';

// A provisioning run as the Server page shows it (deploy Phase 3 plan §3.3, §3.6, §3.8), as plain functions of the
// contract's values: the job the run view follows, each state's tone, the other saved Servers on the same machine,
// and the deploy user's own Server record.

/** `detached` isn't final: it waits for an explicit Continue (deploy.provision.resume). */
export const isFinalRun = (state: ProvisionRunState): boolean =>
  state === 'succeeded' || state === 'failed' || state === 'cancelled';

const RUN_TONES: Readonly<Record<ProvisionRunState, Tone>> = {
  running: 'warning',
  waitingGuard: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  detached: 'warning',
};

const MODULE_TONES: Readonly<Record<ProvisionRunModuleState, Tone>> = {
  done: 'success',
  off: 'neutral',
  pending: 'neutral',
  running: 'warning',
  waitingGuard: 'warning',
  succeeded: 'success',
  skipped: 'success',
  failed: 'danger',
  reverted: 'danger',
  cancelled: 'neutral',
  stopped: 'neutral',
};

/** A run's state pill: always shown with the state in words. */
export const runTone = (state: ProvisionRunState): Tone => RUN_TONES[state];
export const runModuleTone = (state: ProvisionRunModuleState): Tone => MODULE_TONES[state];

/**
 * The job the run view shows: the current module's newest; once the run stopped, the newest of the module that
 * stopped it. None between modules (a run waiting to continue) or after a run that finished.
 */
export function runJobId(run: ProvisionRun): string | null {
  const id = run.currentModule ?? run.failedModule;
  const module =
    id === null ? run.modules.find((m) => m.state === 'cancelled') : run.modules.find((m) => m.id === id);
  return module?.jobIds.at(-1) ?? null;
}

/**
 * The other saved Servers that reach this one's machine as another user (§3.6), root's first: the deploy user's page
 * names one for server changes, and the run's follow-up finds the deploy user's own record among them.
 */
export function peersOf(server: Server, saved: readonly Server[]): Server[] {
  return saved
    .filter((other) => other.id !== server.id && other.user !== server.user && isSameMachine(server, other))
    .sort((a, b) => Number(b.user === 'root') - Number(a.user === 'root'));
}

/**
 * The deploy user's Server record (§3.6): the provisioning login's address, route, keys and tag, with the deploy
 * user. It holds nothing secret, and never a password method: the deploy user has no password.
 */
export function deployServerDraft(server: Server, user: string): ServerDraft {
  return {
    name: `${user}@${server.name}`,
    host: server.host,
    port: server.port,
    user,
    auth: server.auth === 'agent' || server.auth === 'key' ? server.auth : 'auto',
    keyPath: server.keyPath,
    jumpHosts: server.jumpHosts,
    environment: server.environment,
    color: server.color,
    secretPolicy: server.secretPolicy,
  };
}

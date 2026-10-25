import { brand } from '@suite/brand';
import type { ProvisionRun, Server, ServerManagedState } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { hasProfile } from '../composables/provision';
import { deployServerDraft, isFinalRun, peersOf, runJobId, runModuleTone, runTone } from '../composables/run';

// WP 15.19b (deploy Phase 3 plan §3.3, §3.6, §3.8, PR 8; DEPLOY-34, DEPLOY-36): the run view's rules, as plain
// functions of the contract's values. The view follows the current module's newest job, and once the run stopped, the
// job that stopped it; a run's and a module's state read in words and a tone; the deploy user's Server record is the
// provisioning login's with the deploy user and nothing secret; the other records on the same machine are the
// Server page's way to make server changes; and a Server with no recorded profile is one the Overview offers to
// provision.

const RUN: ProvisionRun = {
  provisionId: 'prov_1',
  serverId: 's1',
  serverName: 'web-1',
  projectId: null,
  environmentKey: null,
  state: 'running',
  currentModule: 'user',
  startedAt: '2026-10-25T10:00:00.000Z',
  finishedAt: null,
  failedModule: null,
  profile: {
    version: 1,
    php: ['8.4'],
    cliDefault: '8.4',
    database: 'none',
    redis: false,
    node: null,
    deployUser: 'deploy',
    authorizedKeys: ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILbSUuynPOmzFlTpLTR43DeKPIc8F00BIzTjYIjvpcRk me'],
    rootLogin: 'keys',
    swapMiB: 2048,
    timezone: 'UTC',
    unattendedUpgrades: true,
    fail2ban: false,
  },
  modules: [
    { id: 'base', state: 'succeeded', jobIds: ['job_base'] },
    { id: 'user', state: 'running', jobIds: ['job_user_1', 'job_user_2'] },
    { id: 'ssh', state: 'pending', jobIds: [] },
  ],
  error: null,
};

const SERVER: Server = {
  id: 's1',
  name: 'web-1',
  host: 'Web-1.example.com',
  port: 22,
  user: 'root',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [{ alias: 'bastion', host: null, port: null, user: null, auth: 'agent', keyFile: null }],
  environment: 'staging',
  color: '#2563eb',
  secretPolicy: 'ask',
};

describe('the job the run view follows', () => {
  it('is the current module’s newest job', () => {
    expect(runJobId(RUN)).toBe('job_user_2');
  });

  it('is the newest job of the module that stopped the run, once it stopped', () => {
    const failed: ProvisionRun = {
      ...RUN,
      state: 'failed',
      currentModule: null,
      failedModule: 'user',
      modules: RUN.modules.map((m) => (m.id === 'user' ? { ...m, state: 'reverted' } : m)),
    };
    expect(runJobId(failed)).toBe('job_user_2');
    const cancelled: ProvisionRun = {
      ...failed,
      state: 'cancelled',
      failedModule: null,
      modules: RUN.modules.map((m) => (m.id === 'user' ? { ...m, state: 'cancelled' } : m)),
    };
    expect(runJobId(cancelled)).toBe('job_user_2');
  });

  it('is none for a finished run, or one waiting to continue between modules', () => {
    const modules = RUN.modules.map((m) => ({ ...m, state: 'succeeded' as const }));
    expect(runJobId({ ...RUN, state: 'succeeded', currentModule: null, modules })).toBeNull();
    expect(runJobId({ ...RUN, state: 'detached', currentModule: null })).toBeNull();
  });
});

describe('states', () => {
  it('a run is final once it succeeded, failed or was cancelled; detached waits for Continue', () => {
    expect(isFinalRun('succeeded')).toBe(true);
    expect(isFinalRun('failed')).toBe(true);
    expect(isFinalRun('cancelled')).toBe(true);
    expect(isFinalRun('running')).toBe(false);
    expect(isFinalRun('waitingGuard')).toBe(false);
    expect(isFinalRun('detached')).toBe(false);
  });

  it('each state has a tone, with danger for a failure or a revert', () => {
    expect(runTone('succeeded')).toBe('success');
    expect(runTone('failed')).toBe('danger');
    expect(runTone('waitingGuard')).toBe('warning');
    expect(runTone('detached')).toBe('warning');
    expect(runModuleTone('reverted')).toBe('danger');
    expect(runModuleTone('skipped')).toBe('success');
    expect(runModuleTone('stopped')).toBe('neutral');
    expect(runModuleTone('running')).toBe('warning');
  });
});

describe('the deploy user’s Server', () => {
  it('is the provisioning login’s record with the deploy user, and nothing secret', () => {
    expect(deployServerDraft(SERVER, 'deploy')).toEqual({
      name: 'deploy@web-1',
      host: 'Web-1.example.com',
      port: 22,
      user: 'deploy',
      auth: 'agent',
      keyPath: null,
      jumpHosts: SERVER.jumpHosts,
      environment: 'staging',
      color: '#2563eb',
      secretPolicy: 'ask',
    });
  });

  it('keeps a key file, and never a password method: the deploy user has no password', () => {
    const key = deployServerDraft({ ...SERVER, auth: 'key', keyPath: '~/.ssh/id_ed25519' }, 'deploy');
    expect([key.auth, key.keyPath]).toEqual(['key', '~/.ssh/id_ed25519']);
    expect(deployServerDraft({ ...SERVER, auth: 'password' }, 'deploy').auth).toBe('auto');
    expect(deployServerDraft({ ...SERVER, auth: 'keyboardInteractive' }, 'deploy').auth).toBe('auto');
  });
});

describe('the same machine', () => {
  const other = (id: string, user: string, changes: Partial<Server> = {}): Server => ({
    ...SERVER,
    id,
    name: `${user}@web-1`,
    user,
    ...changes,
  });

  it('lists the other records that reach it as another user, root’s first', () => {
    const deploy = other('s2', 'deploy');
    const peers = peersOf(deploy, [
      deploy,
      other('s3', 'ubuntu'),
      other('s1', 'root', { host: 'web-1.EXAMPLE.com' }),
      other('s4', 'deploy'),
      other('s5', 'root', { port: 2222 }),
      other('s6', 'root', { jumpHosts: [] }),
    ]);
    expect(peers.map((s) => s.id)).toEqual(['s1', 's3']);
  });
});

describe('the profile the Server records', () => {
  const state = (paths: string[]): ServerManagedState => ({
    files: paths.map((path) => ({
      path,
      area: 'provision',
      drift: 'none',
      projectLabel: null,
      environmentKey: null,
    })),
    sites: [],
    workers: [],
    cron: [],
    firewall: null,
    certificates: null,
    environments: [],
  });

  it('is there once provisioning wrote its managed file', () => {
    expect(hasProfile(state([`/etc/${brand.executableName}/provision.conf`]))).toBe(true);
    expect(hasProfile(state([`/etc/apt/apt.conf.d/${brand.executableName}-auto-upgrades`]))).toBe(false);
    expect(hasProfile(state([]))).toBe(false);
  });
});

import { brand } from '@suite/brand';
import { DEPLOY_METHODS } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/testing';
import { setup } from '../helpers';
import { confirmAll } from './helpers';

// 2.69.0 in the mock (brief 2026-11-14, B3): push-to-deploy from GitLab CI, to the fleet environment's two Servers,
// and through a jump host.

const exe = brand.executableName;
const SHOP = PROJECT_IDS.shop;
const fleet = { projectId: SHOP, environmentKey: 'fleet' };

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function open() {
  const opened = setup({ scenario: 'deploy' });
  teardown = opened.close;
  return opened;
}

describe('push-to-deploy, 2.69.0', () => {
  it('writes a GitLab workflow under .gitlab/ci, deploying $CI_COMMIT_SHA from a pinned Alpine', async () => {
    const { core } = open();
    const status = await core.deploy.ci.status({ ...fleet, provider: 'gitlab' });
    expect(status).toMatchObject({
      provider: 'gitlab',
      workflow: { path: `.gitlab/ci/${exe}-deploy-fleet.yml` },
    });
    expect(status.workflow.text).toContain('image: alpine:3.22');
    expect(status.workflow.text).toContain('$CI_COMMIT_SHA prepare');
    expect((await core.deploy.ci.status(fleet)).provider).toBe('github');
  });

  it('plans every Server for one key, the migrate one first and alone migrating, and installs it on each', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const plan = await core.deploy.ci.plan({ ...fleet, action: 'install', provider: 'gitlab' });
    expect(plan.servers.map((s) => [s.serverId, s.migrate])).toEqual([
      [SAVED_SERVER_IDS.web1, true],
      [SAVED_SERVER_IDS.web2, false],
    ]);
    expect(plan).toMatchObject({
      serverId: SAVED_SERVER_IDS.web1,
      keyLine: plan.servers[0]!.keyLine,
      jumps: [],
    });
    expect(plan.servers[0]!.script).toContain('(prepare|preswitch|switch|abort)');
    expect(DEPLOY_METHODS['deploy.ci.plan'].result.safeParse(plan).success).toBe(true);
    await core.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    const status = await core.deploy.ci.status(fleet);
    expect(status.servers.map((s) => s.state)).toEqual(['installed', 'installed']);
    off();
  });

  it('gives a jump host a tunnel-only line and refuses one saved by its ssh config name alone', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const web2 = (await core.servers.list()).find((s) => s.id === SAVED_SERVER_IDS.web2)!;
    const { id, ...draft } = web2;
    const hop = {
      alias: null,
      host: 'bastion.example.com',
      port: 2222,
      user: 'jump',
      auth: 'agent',
      keyFile: null,
    };
    await core.servers.update({ id, draft: { ...draft, jumpHosts: [{ ...hop, auth: 'agent' as const }] } });
    const plan = await core.deploy.ci.plan({ ...fleet, action: 'install' });
    expect(plan.jumps).toMatchObject([
      { host: 'bastion.example.com', port: 2222, user: 'jump', keyPlace: 'jump' },
    ]);
    expect(plan.jumps[0]!.keyLine).toMatch(
      new RegExp(
        `^restrict,port-forwarding,permitopen="web-2\\.shop\\.example\\.com:22",command="/bin/false" ssh-ed25519 \\S+ ${exe}-cijump-fleet$`,
      ),
    );
    expect(plan.workflow!.text).toContain('-J jump@bastion.example.com:2222');
    await core.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
    expect((await core.deploy.ci.status(fleet)).jumps).toMatchObject([
      { state: 'installed', keyPlace: 'jump' },
    ]);
    const aliasOnly = { ...hop, alias: 'bastion', host: null, user: null, auth: 'agent' as const };
    await core.servers.update({ id, draft: { ...draft, jumpHosts: [aliasOnly] } });
    expect((await core.deploy.ci.status(fleet)).problems).toEqual(['ciNeedsDirectSsh']);
    await expect(core.deploy.ci.plan({ ...fleet, action: 'rotate' })).rejects.toMatchObject({
      data: { reason: 'ciNeedsDirectSsh' },
    });
    off();
  });
});

import { readFileSync } from 'node:fs';

import { sshPublicKeyParts } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fingerprintOf } from '#core/applets/deploy/provision/keys';
import { KEY, labCore } from './deploy-lab';

// deploy.provision.* against server-lab (deploy Phase 3 plan §6 PR 9b; test/env/README.md, "server-lab"): Ubuntu 24.04
// with passwordless sudo, in a container, so without systemd. The read-only check reads it as the core does on a real
// Server (its login's keys, fingerprinted; the facts), and finds the one precondition a container can't meet; the plan
// refuses on it before anything is planned. Provisioning itself needs a VM (pnpm test:vm). Runs in the dev run only
// (`pnpm test:integration`).

const lab = labCore();
let serverId = '';
beforeAll(async () => {
  serverId = await lab.server('server-lab');
});
afterAll(() => lab.close());

describe('server-lab, provisioning', () => {
  it('checks it read-only: every precondition but systemd, the login’s key, and its facts', async () => {
    const check = await lab.client.deploy.provision.check({ serverId });
    expect(check.preconditions.map((p) => [p.id, p.status])).toEqual([
      ['os', 'ok'],
      ['systemd', 'fail'],
      ['apt', 'ok'],
      ['privilege', 'ok'],
      ['login', 'ok'],
    ]);
    expect(check.preconditions.find((p) => p.id === 'systemd')?.hint).toBe('Provisioning needs systemd.');
    // The login's authorized_keys holds the test key: listed, offered, fingerprinted as ssh-keygen -lf does.
    const parts = sshPublicKeyParts(readFileSync(`${KEY}.pub`, 'utf8').trim())!;
    expect(check.loginKeys).toContainEqual(
      expect.objectContaining({ fingerprint: fingerprintOf(parts.blob), offered: true }),
    );
    expect(check.suggested.authorizedKeys.length).toBeGreaterThan(0);
    expect(check.facts).toMatchObject({ sshPort: 22 });
    expect(check.facts.memoryKb).toBeGreaterThan(0);
    expect(check.profile).toBeNull();
  });

  it('refuses to plan without systemd, before anything changes', async () => {
    const { suggested } = await lab.client.deploy.provision.check({ serverId });
    await expect(lab.client.deploy.provision.plan({ serverId, profile: suggested })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noSystemd' },
    });
    expect((await lab.client.deploy.provision.list({ serverId })).runs).toEqual([]);
  });
});

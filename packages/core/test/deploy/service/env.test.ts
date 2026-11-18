import { describe, expect, it } from 'vitest';

import { SECTION, useDeployCore, type DeployTestCore } from './core';

// Deploy Phase 2 plan §3.6 and §4.3 (DEPLOY-17 to DEPLOY-19): the `.env` keys and the deploy key through the core,
// against the fake deploy server. Each write walks the `write` rung of the Project environment (team floors apply),
// summarised by key names; no prompt, event or answer carries a value.

const start = useDeployCore();

async function linked(t: DeployTestCore, file?: Record<string, unknown>) {
  const ids = await t.project(file);
  return {
    ...ids,
    dev: { projectId: ids.projectId, environmentKey: 'dev' },
    staging: { projectId: ids.projectId, environmentKey: 'staging' },
  };
}

const SECRET = 'sup3r-secret-value';

describe('deploy.env', () => {
  it('writes on the write rung, naming the keys only, and lists them back without values', async () => {
    const t = start();
    const { serverId, staging } = await linked(t);
    t.answer(true);
    await t.client.deploy.env.set({
      ...staging,
      changes: [
        { name: 'APP_KEY', secret: SECRET },
        { name: 'MAIL_PASSWORD', secret: `${SECRET}-2` },
        { name: 'OLD_KEY', secret: null },
      ],
    });
    expect(t.prompts.at(-1)).toMatchObject({
      kind: 'confirm',
      riskClass: 'write',
      rung: 'confirm',
      target: 'web-1:/var/www/app-staging/shared/.env',
      summary: 'Set APP_KEY, MAIL_PASSWORD; remove OLD_KEY · web-1:/var/www/app-staging/shared/.env',
    });
    expect(t.server.folder(serverId, '/var/www/app-staging').env?.get('APP_KEY')).toBe(SECRET);
    expect(await t.client.deploy.env.keys(staging)).toEqual({
      file: '/var/www/app-staging/shared/.env',
      exists: true,
      keys: [
        { name: 'APP_KEY', empty: false },
        { name: 'MAIL_PASSWORD', empty: false },
      ],
      truncated: false,
    });
    expect(JSON.stringify([t.prompts, t.events])).not.toContain(SECRET);
  });

  it('asks at the team floor’s rung, and writes nothing when declined', async () => {
    const t = start();
    const { serverId, dev } = await linked(t, { deploy: SECTION, safety: { dev: { write: 'typed' } } });
    t.answer(false);
    await expect(
      t.client.deploy.env.set({ ...dev, changes: [{ name: 'APP_KEY', secret: SECRET }] }),
    ).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(t.prompts.at(-1)).toMatchObject({ riskClass: 'write', rung: 'typed' });
    expect(t.server.folder(serverId, '/var/www/app-dev').env).toBeNull();
  });

  it('refuses a value phpdotenv can’t read back before asking anything', async () => {
    const t = start();
    const { staging } = await linked(t);
    t.answer(true);
    let caught: unknown = null;
    try {
      await t.client.deploy.env.set({ ...staging, changes: [{ name: 'APP_KEY', secret: `${SECRET}\nmore` }] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsupportedEnvValue' } });
    expect(JSON.stringify(caught)).not.toContain(SECRET);
    expect(t.prompts).toEqual([]);
  });

  it('refuses a Server that isn’t the environment’s', async () => {
    const t = start();
    const { staging } = await linked(t);
    await expect(t.client.deploy.env.keys({ ...staging, serverId: 'srv_other' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'notLinked' },
    });
  });

  it('has no baseline for a first deploy', async () => {
    const t = start();
    const { projectId, dev } = await linked(t);
    for (const environmentKey of ['dev', 'staging'])
      await t.client.deploy.recipe.approve({ projectId, environmentKey });
    await t.client.deploy.env.set({ ...dev, changes: [{ name: 'APP_KEY', secret: SECRET }] });
    const { deployId } = await t.client.deploy.start(dev);
    await t.reach(deployId, 'succeeded');
    expect(await t.client.deploy.env.changedSince({ deployId })).toEqual({
      baseline: null,
      added: [],
      removed: [],
      changed: [],
    });
    await expect(t.client.deploy.env.changedSince({ deployId, serverId: 'srv_other' })).rejects.toMatchObject({
      data: { reason: 'notLinked' },
    });
  });
});

describe('deploy.repoKey', () => {
  it('creates the key and trusts the git host on the write rung', async () => {
    const t = start();
    const { staging } = await linked(t);
    t.answer(true);
    const key = await t.client.deploy.repoKey.create(staging);
    expect(t.prompts.at(-1)).toMatchObject({
      riskClass: 'write',
      rung: 'confirm',
      target: 'web-1:/var/www/app-staging',
      summary: 'Create a deploy key · web-1:/var/www/app-staging',
    });
    const { host } = await t.client.deploy.repoKey.get(staging);
    const fingerprint = host?.fingerprints[0]?.fingerprint ?? '';
    await t.client.deploy.repoKey.trustHost({ ...staging, fingerprint });
    expect(t.prompts.at(-1)).toMatchObject({
      riskClass: 'write',
      summary: `Trust github.com:22 (${fingerprint}) · web-1:/var/www/app-staging`,
    });
    expect(await t.client.deploy.repoKey.get(staging)).toMatchObject({ key, host: { known: true } });
  });

  it('refuses to trust a repository with no SSH host', async () => {
    const t = start();
    const { staging } = await linked(t, {
      deploy: { ...SECTION, recipe: { ...SECTION.recipe, repository: 'https://github.com/example/app.git' } },
    });
    expect(await t.client.deploy.repoKey.get(staging)).toEqual({ key: null, host: null });
    await expect(
      t.client.deploy.repoKey.trustHost({ ...staging, fingerprint: `SHA256:${'A'.repeat(43)}` }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noRepositoryHost' } });
  });
});

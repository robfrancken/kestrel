import type { PromptRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/testing';
import { setup } from '../helpers';

// Deploy Phase 2 plan §3.6 in the mock: staging's write-only .env keys, the keys changed since the last good deploy,
// and the deploy key (none until created) with the git host trusted by fingerprint.

const SHOP = PROJECT_IDS.shop;
const staging = { projectId: SHOP, environmentKey: 'staging' };
const SECRET = `s3cr"et '$HOME \\ #x`;

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function open() {
  const opened = setup({ scenario: 'deploy' });
  teardown = opened.close;
  return opened;
}

/** Answers every confirm prompt; records the prompts and every event this window gets. */
function watchAll(core: CoreClient): { off: () => void; seen: PromptRequest[]; events: unknown[] } {
  const seen: PromptRequest[] = [];
  const events: unknown[] = [];
  const offs = [
    core.on('prompt.request', (prompt) => {
      seen.push(prompt);
      if (prompt.kind === 'confirm')
        void core.prompts.respond({
          promptId: prompt.promptId,
          response: { kind: 'confirm', confirmed: true },
        });
    }),
    core.on('notification.posted', (event) => events.push(event)),
    core.on('timeline.appended', (event) => events.push(event)),
  ];
  return { off: () => offs.forEach((off) => off()), seen, events };
}

describe('the .env key editor', () => {
  it('lists key names and emptiness, never values', async () => {
    const { core } = open();
    const keys = await core.deploy.env.keys(staging);
    expect(keys).toMatchObject({ file: '/var/www/shop-staging/shared/.env', exists: true, truncated: false });
    expect(keys.keys).toContainEqual({ name: 'APP_KEY', empty: false });
    expect(keys.keys).toContainEqual({ name: 'MAIL_PASSWORD', empty: true });
    expect(JSON.stringify(keys)).not.toContain('base64:');
  });

  it('sets and removes keys on the write rung, naming keys only, and never sends a value back', async () => {
    const { core } = open();
    const { off, seen, events } = watchAll(core);
    await core.deploy.env.set({
      ...staging,
      changes: [
        { name: 'MAIL_PASSWORD', secret: SECRET },
        { name: 'NEW_KEY', secret: 'x' },
        { name: 'OLD_FLAG', secret: null },
      ],
    });
    off();
    expect(seen).toHaveLength(1);
    const prompt = JSON.stringify(seen[0]);
    expect(prompt).toContain('MAIL_PASSWORD');
    expect(prompt).not.toContain('s3cr');
    const names = (await core.deploy.env.keys(staging)).keys;
    expect(names).toContainEqual({ name: 'MAIL_PASSWORD', empty: false });
    expect(names).toContainEqual({ name: 'NEW_KEY', empty: false });
    expect(names.some((k) => k.name === 'OLD_FLAG')).toBe(false);
    expect(JSON.stringify(events)).not.toContain('s3cr');
  });

  it('refuses a value phpdotenv wouldn’t read back, naming the key and not the value', async () => {
    const { core } = open();
    for (const secret of ['a\nb', 'a\u0000b', "it's ${HOME}"]) {
      const error: unknown = await core.deploy.env
        .set({ ...staging, changes: [{ name: 'APP_NAME', secret }] })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsupportedEnvValue' } });
      expect(JSON.stringify(error)).toContain('APP_NAME');
      expect(JSON.stringify(error)).not.toContain(secret.slice(-3));
    }
  });

  it('names the keys changed since the release before a run, or says there is no snapshot', async () => {
    const { core } = open();
    const since = await core.deploy.env.changedSince({ deployId: 'dep_seed_staging_2' });
    expect(since.baseline).toMatchObject({ deployId: 'dep_seed_staging_1' });
    expect(since).toMatchObject({ added: ['MAIL_HOST'], removed: [], changed: ['APP_KEY'] });
    expect((await core.deploy.env.changedSince({ deployId: 'dep_seed_staging_1' })).baseline).toBeNull();
  });

  it('reads one Server of a fleet, and refuses one that isn’t linked', async () => {
    const { core } = open();
    const fleet = { projectId: SHOP, environmentKey: 'fleet' };
    expect((await core.deploy.env.keys({ ...fleet, serverId: SAVED_SERVER_IDS.web2 })).file).toBe(
      '/var/www/shop-fleet/shared/.env',
    );
    await expect(core.deploy.env.keys({ ...staging, serverId: SAVED_SERVER_IDS.web2 })).rejects.toMatchObject(
      {
        code: 'NOT_FOUND',
        data: { reason: 'notLinked' },
      },
    );
  });
});

describe('the deploy key', () => {
  it('creates the key on the Server once, and trusts the git host only by the fingerprint shown', async () => {
    const { core } = open();
    const before = await core.deploy.repoKey.get(staging);
    expect(before.key).toBeNull();
    expect(before.host).toMatchObject({ name: 'github.com', port: 22, known: false });
    const fingerprint = before.host!.fingerprints[0]!.fingerprint;
    const { off } = watchAll(core);
    const key = await core.deploy.repoKey.create(staging);
    expect(key.publicKey).toMatch(/^ssh-ed25519 /);
    await expect(core.deploy.repoKey.create(staging)).rejects.toMatchObject({
      data: { reason: 'repoKeyExists' },
    });
    await expect(
      core.deploy.repoKey.trustHost({ ...staging, fingerprint: `SHA256:${'B'.repeat(43)}` }),
    ).rejects.toMatchObject({ data: { reason: 'hostKeyChanged' } });
    await core.deploy.repoKey.trustHost({ ...staging, fingerprint });
    off();
    expect(await core.deploy.repoKey.get(staging)).toMatchObject({ key, host: { known: true } });
  });
});

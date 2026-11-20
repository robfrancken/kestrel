import { describe, expect, it } from 'vitest';

import { CODE_SCRATCHPAD_IDS } from '#mock-core/applets/code/fixtures';
import { PROJECT_IDS } from '#mock-core/testing';
import { record, setup } from '../helpers';

const SHOP = PROJECT_IDS.shop;

describe('code.scratchpads', () => {
  it('lists a Project’s and the global scratchpads, newest first, with its shared files', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const list = await core.code.scratchpads.list({ projectId: SHOP });
    expect(list.personal.map((s) => s.name)).toEqual(['users', 'orders', 'scratch']);
    expect(list.shared).toEqual([
      expect.objectContaining({ projectId: SHOP, fileName: 'top-customers.php', name: 'top-customers' }),
    ]);
    const global = await core.code.scratchpads.list({});
    expect(global).toEqual({ personal: [expect.objectContaining({ name: 'scratch' })], shared: [] });
    await expect(core.code.scratchpads.list({ projectId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    close();
  });

  it('creates, gets, updates and removes a global scratchpad', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const pad = await core.code.scratchpads.create({
      draft: { name: 'tmp', code: '1;', projectId: null, environmentKey: null },
    });
    expect(await core.code.scratchpads.get({ id: pad.id })).toEqual(pad);
    const renamed = await core.code.scratchpads.update({ id: pad.id, patch: { name: 'renamed' } });
    expect(renamed).toMatchObject({ id: pad.id, name: 'renamed', code: '1;' });
    await core.code.scratchpads.remove({ id: pad.id });
    await expect(core.code.scratchpads.get({ id: pad.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.code.scratchpads.remove({ id: pad.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.code.scratchpads.update({ id: pad.id, patch: {} })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    close();
  });

  it('refuses an unknown Project or environment', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const draft = { name: 'x', code: '', projectId: 'nope', environmentKey: null };
    await expect(core.code.scratchpads.create({ draft })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      core.code.scratchpads.create({ draft: { ...draft, projectId: SHOP, environmentKey: 'qa' } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    close();
  });

  // Review Focus 5.
  it('keeps a code/scratchpad link that follows the scratchpad', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const changes = record(core, ['projects.changed']);
    const links = async (environmentKey: string) =>
      (await core.projects.resolve({ projectId: SHOP, environmentKey })).links.filter(
        (l) => l.applet === 'code',
      );

    const pad = await core.code.scratchpads.create({
      draft: { name: 'invoices', code: '', projectId: SHOP, environmentKey: null },
    });
    expect(await links('local')).toContainEqual({
      applet: 'code',
      kind: 'scratchpad',
      targetId: pad.id,
      name: 'invoices',
      environment: null,
    });
    expect(changes.map((c) => c.payload)).toEqual([{ projectId: SHOP, reason: 'links' }]);

    await core.code.scratchpads.update({ id: pad.id, patch: { environmentKey: 'staging' } });
    expect((await links('local')).map((l) => l.targetId)).not.toContain(pad.id);
    expect((await links('staging')).map((l) => l.targetId)).toEqual([pad.id]);
    expect(changes).toHaveLength(2);

    await core.code.scratchpads.update({ id: pad.id, patch: { code: 'edited;' } });
    expect(changes).toHaveLength(2);

    await core.code.scratchpads.remove({ id: pad.id });
    expect(await links('staging')).toEqual([]);
    expect(changes.map((c) => c.payload.reason)).toEqual(['links', 'links', 'links']);
    close();
  });

  it('drops the link when a scratchpad becomes global', async () => {
    const { core, mock, close } = setup({ scenario: 'code' });
    const moved = await core.code.scratchpads.update({
      id: CODE_SCRATCHPAD_IDS.users,
      patch: { projectId: null },
    });
    expect(moved).toMatchObject({ projectId: null, environmentKey: null });
    expect(mock.state.projectLinks.some((l) => l.targetId === CODE_SCRATCHPAD_IDS.users)).toBe(false);
    close();
  });

  it('saves a Project scratchpad to the repository, asking before it overwrites', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const pad = await core.code.scratchpads.create({
      draft: { name: 'Top Users!', code: 'return 1;', projectId: SHOP, environmentKey: null },
    });
    const first = await core.code.scratchpads.saveToRepository({ id: pad.id });
    expect(first.status).toBe('written');
    expect(first.path).toMatch(/^\/Users\/dev\/Code\/shop\/\.[a-z0-9-]+\/code\/top-users\.php$/);
    expect(await core.code.scratchpads.saveToRepository({ id: pad.id })).toEqual({
      status: 'exists',
      path: first.path,
    });
    await core.code.scratchpads.update({ id: pad.id, patch: { code: 'return 2;' } });
    expect(await core.code.scratchpads.saveToRepository({ id: pad.id, overwrite: true })).toEqual(first);
    const { shared } = await core.code.scratchpads.list({ projectId: SHOP });
    expect(shared.find((s) => s.fileName === 'top-users.php')?.code).toBe('<?php\n\nreturn 2;');
    await expect(
      core.code.scratchpads.saveToRepository({ id: CODE_SCRATCHPAD_IDS.scratch }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    close();
  });

  it('saves to the repository as a valid PHP file, adding `<?php` only when the code has none', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const bare = await core.code.scratchpads.create({
      draft: { name: 'bare', code: "echo 'hi';", projectId: SHOP, environmentKey: null },
    });
    const tagged = await core.code.scratchpads.create({
      draft: { name: 'tagged', code: "<?php echo 'hi';", projectId: SHOP, environmentKey: null },
    });
    await core.code.scratchpads.saveToRepository({ id: bare.id });
    await core.code.scratchpads.saveToRepository({ id: tagged.id });
    const { shared } = await core.code.scratchpads.list({ projectId: SHOP });
    expect(shared.find((s) => s.fileName === 'bare.php')?.code).toBe("<?php\n\necho 'hi';");
    expect(shared.find((s) => s.fileName === 'tagged.php')?.code).toBe("<?php echo 'hi';");
    close();
  });

  it('writes a shared file', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const written = await core.code.scratchpads.writeShared({
      projectId: SHOP,
      fileName: 'top-customers.php',
      code: 'return 3;',
    });
    expect(written).toMatchObject({ projectId: SHOP, fileName: 'top-customers.php', code: 'return 3;' });
    expect((await core.code.scratchpads.list({ projectId: SHOP })).shared).toEqual([written]);
    await expect(
      core.code.scratchpads.writeShared({ projectId: PROJECT_IDS.oldShop, fileName: 'a.php', code: '' }),
    ).rejects.toMatchObject({ code: 'PROJECT_FOLDER_MISSING' });
    close();
  });
});

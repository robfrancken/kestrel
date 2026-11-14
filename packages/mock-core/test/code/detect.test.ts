import { describe, expect, it } from 'vitest';

import { PROJECT_IDS } from '#mock-core/testing';
import { setup } from '../helpers';

describe('code.detect', () => {
  it('finds the fake PHP and the folder’s Laravel app and Docker services', async () => {
    const { core, close } = setup({ scenario: 'code' });
    expect(await core.code.detect({ projectId: PROJECT_IDS.shop })).toEqual({
      php: { binary: '/opt/homebrew/bin/php', version: '8.3.12' },
      laravel: true,
      dockerServices: ['laravel.test', 'mysql', 'redis'],
    });
    expect(await core.code.detect({ path: '/Users/dev/Code/blog' })).toMatchObject({
      laravel: false,
      dockerServices: [],
    });
    expect(await core.code.detect({ path: '/somewhere/else' })).toMatchObject({
      laravel: false,
      dockerServices: [],
    });
    expect(await core.code.detect({})).toMatchObject({ laravel: false });
    await expect(core.code.detect({ projectId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    close();
  });

  it('uses code.phpBinary, and rejects one that isn’t there', async () => {
    const { core, close } = setup();
    await core.settings.set({ key: 'code.phpBinary', value: '/opt/homebrew/bin/php' });
    expect((await core.code.detect({})).php?.binary).toBe('/opt/homebrew/bin/php');
    await core.settings.set({ key: 'code.phpBinary', value: '/usr/local/bin/php7' });
    await expect(core.code.detect({})).rejects.toMatchObject({
      code: 'TOOL_NOT_FOUND',
      data: { tool: 'php' },
    });
    close();
  });

  it('lists the PHP runtimes for the picker, Lerd’s wrapper running code but never serving', async () => {
    const { core, close } = setup();
    const { php } = await core.code.runtimes({ refresh: true });
    expect(
      php.map(({ binary, wrapper, usable, runsCode }) => ({ binary, wrapper, usable, runsCode })),
    ).toEqual([
      { binary: '/opt/homebrew/bin/php', wrapper: null, usable: true, runsCode: true },
      { binary: '/Users/dev/.local/share/lerd/bin/php', wrapper: 'lerd', usable: false, runsCode: true },
    ]);
    await core.settings.set({ key: 'code.phpBinary', value: '/Users/dev/.local/share/lerd/bin/php' });
    expect((await core.code.detect({})).php).toEqual({
      binary: '/Users/dev/.local/share/lerd/bin/php',
      version: '8.4.15',
    });
    close();
  });

  it('finds no PHP in the errors scenario', async () => {
    const { core, close } = setup({ scenario: 'errors' });
    expect((await core.code.detect({})).php).toBeNull();
    close();
  });
});

describe('code.classNames', () => {
  it('returns the folder’s classes, or none', async () => {
    const { core, close } = setup({ scenario: 'code' });
    expect(await core.code.classNames({ projectId: PROJECT_IDS.shop })).toContain('App\\Models\\User');
    expect(await core.code.classNames({ projectId: PROJECT_IDS.broken })).toEqual([]);
    await expect(core.code.classNames({ projectId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    close();
  });
});

import { CodeProjectSectionSchema, ProjectFileSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { CODE_SCRATCHPAD_IDS, FAKE_CODE_FOLDERS, FAKE_PHP } from '#mock-core/applets/code/fixtures';
import { readProjectFile } from '#mock-core/runtime/projects';
import { FAKE_FOLDERS, PROJECT_IDS } from '#mock-core/testing';
import { setup } from '../helpers';

const SHOP = '/Users/dev/Code/shop';

describe('the code scenario', () => {
  it('seeds the Projects, three scratchpads with their links, and a shared file', async () => {
    const { mock, core, close } = setup({ scenario: 'code' });
    expect(mock.state.projectRecords.size).toBe(3);
    expect([...mock.state.codeScratchpads.values()].map((s) => s.name).sort()).toEqual([
      'orders',
      'scratch',
      'users',
    ]);
    const links = mock.state.projectLinks.filter((l) => l.applet === 'code' && l.kind === 'scratchpad');
    expect(links).toHaveLength(2); // the global scratchpad has no Project, so no link
    expect(links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetId: CODE_SCRATCHPAD_IDS.users, environmentKey: 'local' }),
        expect.objectContaining({ targetId: CODE_SCRATCHPAD_IDS.orders, environmentKey: 'production' }),
      ]),
    );
    const { shared } = await core.code.scratchpads.list({ projectId: PROJECT_IDS.shop });
    expect(shared.map((s) => s.fileName)).toEqual(['top-customers.php']);
    close();
  });

  it('starts other scenarios without scratchpads', () => {
    for (const scenario of ['default', 'projects'] as const) {
      const { mock, close } = setup({ scenario });
      expect(mock.state.codeScratchpads.size).toBe(0);
      expect(mock.state.projectLinks.filter((l) => l.applet === 'code')).toEqual([]);
      close();
    }
  });
});

describe('code fixtures', () => {
  it("gives shop's project file a code section both schemas accept", () => {
    const { mock, close } = setup({ scenario: 'code' });
    const folder = FAKE_FOLDERS.find((f) => f.rootPath === SHOP)!;
    const file = readProjectFile(mock.state, folder);
    expect(file.state).toBe('ok');
    if (file.state !== 'ok') throw new Error('unreachable');
    expect(ProjectFileSchema.safeParse(file.file).success).toBe(true);
    expect(CodeProjectSectionSchema.parse(file.file['code'])).toEqual({
      environments: {
        local: { target: 'docker', service: 'laravel.test', path: '/var/www/html' },
        production: { target: 'server', path: '/var/www/shop/current' },
      },
    });
    close();
  });

  it('describes the fake PHP and the fake folders', () => {
    expect(FAKE_PHP[0]).toEqual({ binary: '/opt/homebrew/bin/php', version: '8.3.12' });
    expect(FAKE_CODE_FOLDERS[SHOP]).toMatchObject({
      laravel: true,
      dockerServices: ['laravel.test', 'mysql', 'redis'],
    });
    expect(FAKE_CODE_FOLDERS[SHOP]?.classNames).toContain('App\\Models\\User');
    expect(FAKE_CODE_FOLDERS['/Users/dev/Code/blog']).toMatchObject({
      laravel: false,
      dockerServices: [],
      classNames: ['Blog\\Post'],
      shared: [],
    });
  });
});

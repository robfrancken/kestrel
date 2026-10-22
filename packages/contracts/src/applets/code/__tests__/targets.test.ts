import { describe, expect, it } from 'vitest';

import {
  CodeEnvironmentInfoSchema,
  CodeEnvironmentSettingsSchema,
  CodeProjectSectionSchema,
  CodeRunTargetSchema,
  ProjectFileSchema,
} from '#contracts/index';

// Run-code design §3.3 and §10: where a run happens, and the `code` section of the project file.
const section = {
  environments: {
    local: { target: 'docker', service: 'laravel.test', path: '/var/www/html' },
    production: { target: 'server', path: '/var/www/shop/current' },
  },
};
const file = {
  version: 1,
  environments: [
    { key: 'local', name: 'Local', tag: 'local' },
    { key: 'production', name: 'Production', tag: 'production' },
  ],
  code: section,
};

describe('the code project-file section', () => {
  it('parses the spec example through the project file and the code section', () => {
    expect(ProjectFileSchema.parse(file)).toEqual(file);
    expect(CodeProjectSectionSchema.parse(section)).toEqual(section);
  });

  it('defaults to no environments and keeps keys it does not know', () => {
    expect(CodeProjectSectionSchema.parse({})).toEqual({ environments: {} });
    expect(CodeProjectSectionSchema.parse({ ...section, later: { x: 1 } })).toEqual({
      ...section,
      later: { x: 1 },
    });
  });

  it('keeps credentials out: the project file rejects a user or password, naming the full path', () => {
    for (const key of ['user', 'password']) {
      const production = { ...section.environments.production, [key]: 'x' };
      const bad = { ...file, code: { environments: { ...section.environments, production } } };
      const result = ProjectFileSchema.safeParse(bad);
      expect(result.success, key).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path)).toContainEqual([
        'code',
        'environments',
        'production',
        key,
      ]);
    }
  });

  it('rejects a malformed environment key', () => {
    const bad = { environments: { Production: section.environments.production } };
    expect(CodeProjectSectionSchema.safeParse(bad).success).toBe(false);
  });
});

describe('CodeEnvironmentSettingsSchema', () => {
  it('accepts every target, docker with a compose file, and the reserved sites target', () => {
    for (const settings of [
      { target: 'local' },
      { target: 'server', path: '/srv/app' },
      { target: 'docker', service: 'app', path: '/app', composeFile: 'docker/compose.yml' },
      { target: 'sites' },
      { target: 'sites', site: 'shop', later: true },
    ])
      expect(CodeEnvironmentSettingsSchema.parse(settings)).toEqual(settings);
  });

  it.each([
    ['a relative server path', { target: 'server', path: 'var/www' }],
    ['a relative container path', { target: 'docker', service: 'app', path: 'app' }],
    ['an unknown target', { target: 'lambda' }],
    ['docker without a service', { target: 'docker', path: '/app' }],
    ['a service that is not a Compose name', { target: 'docker', service: 'app; rm -rf /', path: '/app' }],
    ['local with an extra key', { target: 'local', path: '/x' }],
    [
      'a compose file outside the folder',
      { target: 'docker', service: 'a', path: '/a', composeFile: '../c.yml' },
    ],
    ['a compose file with ..', { target: 'docker', service: 'a', path: '/a', composeFile: 'x/../../c.yml' }],
    ['an absolute compose file', { target: 'docker', service: 'a', path: '/a', composeFile: '/c.yml' }],
  ])('rejects %s', (_what, settings) =>
    expect(CodeEnvironmentSettingsSchema.safeParse(settings).success).toBe(false),
  );

  it('rejects bad settings inside the section', () => {
    const bad = { environments: { production: { target: 'server', path: 'relative' } } };
    expect(CodeProjectSectionSchema.safeParse(bad).success).toBe(false);
  });
});

describe('CodeRunTargetSchema', () => {
  it.each(['/Users/a/x', 'C:\\work\\x', 'd:/work'])('accepts the local folder %s', (path) =>
    expect(CodeRunTargetSchema.parse({ kind: 'local', path })).toEqual({ kind: 'local', path }),
  );
  it.each(['x/y', '', 'C:x', '\\\\server\\share'])('rejects the local folder %j', (path) =>
    expect(CodeRunTargetSchema.safeParse({ kind: 'local', path }).success).toBe(false),
  );
  it('accepts a site by its id (local sites design §6.3), and rejects other kinds for now', () => {
    expect(CodeRunTargetSchema.parse({ kind: 'site', siteId: 's1' })).toEqual({ kind: 'site', siteId: 's1' });
    expect(CodeRunTargetSchema.safeParse({ kind: 'site', siteId: '' }).success).toBe(false);
    expect(CodeRunTargetSchema.safeParse({ kind: 'server', path: '/x' }).success).toBe(false);
  });
});

describe('CodeEnvironmentInfoSchema', () => {
  it('parses an environment and its problem', () => {
    const info = {
      environmentKey: 'production',
      settings: { target: 'server', path: '/srv' },
      source: 'file',
      serverName: null,
      problem: 'noServer',
    };
    expect(CodeEnvironmentInfoSchema.parse(info)).toEqual(info);
    expect(CodeEnvironmentInfoSchema.safeParse({ ...info, problem: 'other' }).success).toBe(false);
  });

  it('says when a sites environment has no site to run in (local sites design §6.3)', () => {
    const info = {
      environmentKey: 'local',
      settings: { target: 'sites' },
      source: 'file',
      serverName: null,
      problem: 'noSite',
    };
    expect(CodeEnvironmentInfoSchema.parse(info)).toEqual(info);
  });
});

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { appletName } from '../../../packages/brand/src/index.ts';
import {
  extractAllRequirements,
  extractAppletRequirements,
  extractRequirements,
} from '../extract-requirements.ts';
import {
  buildMatrix,
  oses,
  parseManualChecks,
  perfBenchIds,
  renderMarkdown,
  requiresAt,
  specTestsFromList,
  type PlaywrightList,
} from '../generate.ts';

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');

describe('extractRequirements', () => {
  const requirements = extractRequirements(fixture('product.md'));

  it('lists the §4 bullets and the §6 budget rows, in order, and nothing else', () => {
    expect(requirements.map((r) => r.id)).toEqual(['CONN-1', 'CONN-5', 'SAFE-2', 'PERF-1', 'PERF-9']);
  });

  it('keeps a short title and the full first line', () => {
    expect(requirements[0]).toEqual({
      id: 'CONN-1',
      area: 'Connections',
      title: 'Saved connections',
      text: 'Saved connections: create, edit, duplicate, delete.',
    });
    expect(requirements[1]?.title).toBe('SSH tunnels');
    expect(requirements[2]?.title).toBe('Confirmation dialogs list the exact statements');
    expect(requirements[3]).toMatchObject({
      area: 'Performance',
      title: 'Cold start to an interactive welcome view',
    });
  });
});

describe('extractAppletRequirements', () => {
  const requirements = extractAppletRequirements(fixture('applet.md'), 'sites');

  it('reads an applet whose IDs have a prefix of their own, as the monitor’s MON-1…', () => {
    const markdown = '| Id | Requirement |\n|---|---|\n| MON-1 | The overview lists the watched Servers. |\n';
    expect(extractAppletRequirements(markdown, 'monitor', 'MON')).toEqual([
      {
        id: 'MON-1',
        area: 'Monitor',
        title: 'The overview lists the watched Servers',
        text: 'The overview lists the watched Servers.',
      },
    ]);
    expect(extractAppletRequirements(markdown, 'monitor')).toEqual([]);
  });

  it('lists the applet’s own bullets, table rows and phase lists, in order, and no mention or other area’s id', () => {
    expect(requirements.map((r) => r.id)).toEqual([
      'SITES-1',
      'SITES-2',
      'SITES-8',
      'SITES-9',
      'SITES-10',
      'SITES-3',
    ]);
  });

  it('names the area after the applet and keeps the phase of a later-phase requirement', () => {
    expect(requirements[0]).toEqual({
      id: 'SITES-1',
      area: 'Sites',
      title: 'Add a site from a folder',
      text: 'Add a site from a folder. Detection reads files only.',
    });
    expect(requirements[1]?.title).toBe('PHP and Node runtimes');
    expect(requirements[3]).toEqual({
      id: 'SITES-9',
      area: 'Sites',
      title: 'Remove a branch site',
      text: 'Remove a branch site (and its database)',
      phase: 2,
    });
    expect(requirements[4]).toMatchObject({ title: 'The `*.localhost` router', phase: 2 });
    expect(requirements[5]).toEqual({
      id: 'SITES-3',
      area: 'Sites',
      title: 'Start, Stop and Restart a site',
      text: 'Start, Stop and Restart a site.',
    });
  });

  it('reads the suite spec, then each applet spec, and refuses an ID defined twice', () => {
    const files: Record<string, string> = {
      'suite/00-product.md': fixture('product.md'),
      'sites.md': fixture('applet.md'),
    };
    const sources = { suite: 'suite/00-product.md', applets: [{ id: 'sites', file: 'sites.md' }] };
    const all = extractAllRequirements(sources, (file) => files[file] ?? '');
    expect(all.map((r) => r.id)).toEqual([
      ...extractRequirements(fixture('product.md')).map((r) => r.id),
      ...requirements.map((r) => r.id),
    ]);
    files['sites.md'] = `${fixture('applet.md')}\n- **SITES-2** Again.\n`;
    expect(() => extractAllRequirements(sources, (file) => files[file] ?? '')).toThrow(/SITES-2.*twice/);
  });
});

const SPEC_SOURCE = `import { test } from '../fixtures/app';

test('sqlite only', { tag: ['@CONN-1'] }, async () => {});

test.describe('servers', () => {
  test.use({ requires: ['postgres'] });

  test('postgres', { tag: '@CONN-1' }, async () => {});

  test.describe('through ssh', () => {
    test.use({ requires: ['ssh'] });
    test('ssh', { tag: ['@CONN-5', '@SAFE-2'] }, async () => {});
  });
});
`;

const LIST: PlaywrightList = {
  config: { rootDir: '/repo' },
  suites: [
    {
      title: 'e2e/specs/connections.spec.ts',
      file: 'e2e/specs/connections.spec.ts',
      specs: [
        {
          title: 'sqlite only',
          tags: ['CONN-1'],
          file: 'e2e/specs/connections.spec.ts',
          line: 3,
          tests: [{ annotations: [] }],
        },
      ],
      suites: [
        {
          title: 'servers',
          file: 'e2e/specs/connections.spec.ts',
          specs: [
            {
              title: 'postgres',
              tags: ['CONN-1'],
              file: 'e2e/specs/connections.spec.ts',
              line: 8,
              tests: [{ annotations: [] }],
            },
          ],
          suites: [
            {
              title: 'through ssh',
              file: 'e2e/specs/connections.spec.ts',
              specs: [
                {
                  title: 'ssh',
                  tags: ['CONN-5', 'SAFE-2', 'quarantine'],
                  file: 'e2e/specs/connections.spec.ts',
                  line: 12,
                  tests: [
                    { annotations: [{ type: 'fail', description: 'Host key prompt never shows (#90)' }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      title: 'e2e/self-tests/launch.spec.ts',
      file: 'e2e/self-tests/launch.spec.ts',
      specs: [
        {
          title: 'self',
          tags: ['CONN-1'],
          file: 'e2e/self-tests/launch.spec.ts',
          line: 1,
          tests: [{ annotations: [] }],
        },
      ],
    },
  ],
};

describe('requiresAt', () => {
  it('collects test.use requires from the file and every enclosing describe', () => {
    expect(requiresAt(SPEC_SOURCE, 3)).toEqual([]);
    expect(requiresAt(SPEC_SOURCE, 8)).toEqual(['postgres']);
    expect(requiresAt(SPEC_SOURCE, 12)).toEqual(['postgres', 'ssh']);
  });
});

describe('oses', () => {
  it('runs SQLite, Postgres and MySQL everywhere, SSH and MariaDB on Linux only', () => {
    expect(oses([])).toEqual(['macOS', 'Windows', 'Linux']);
    expect(oses(['postgres', 'mysql'])).toEqual(['macOS', 'Windows', 'Linux']);
    expect(oses(['postgres', 'ssh'])).toEqual(['Linux']);
    expect(oses(['mariadb'])).toEqual(['Linux']);
  });
});

describe('specTestsFromList', () => {
  const tests = specTestsFromList(LIST, () => SPEC_SOURCE);

  it('takes only e2e/specs, with requirement tags, requires and expected failures', () => {
    expect(tests).toEqual([
      {
        file: 'e2e/specs/connections.spec.ts',
        line: 3,
        title: 'sqlite only',
        ids: ['CONN-1'],
        requires: [],
        fails: null,
        fixme: false,
        os: null,
      },
      {
        file: 'e2e/specs/connections.spec.ts',
        line: 8,
        title: 'servers › postgres',
        ids: ['CONN-1'],
        requires: ['postgres'],
        fails: null,
        fixme: false,
        os: null,
      },
      {
        file: 'e2e/specs/connections.spec.ts',
        line: 12,
        title: 'servers › through ssh › ssh',
        ids: ['CONN-5', 'SAFE-2'],
        requires: ['postgres', 'ssh'],
        fails: 'Host key prompt never shows (#90)',
        fixme: false,
        os: null,
      },
    ]);
  });
});

describe('a test.fail() declared up front', () => {
  it('takes the bug from its `bug` annotation', () => {
    const list: PlaywrightList = {
      config: { rootDir: '/repo' },
      suites: [
        {
          title: 'e2e/specs/data.spec.ts',
          file: 'e2e/specs/data.spec.ts',
          specs: [
            {
              title: 'reaches the last row',
              tags: ['DATA-1'],
              file: 'e2e/specs/data.spec.ts',
              line: 1,
              tests: [{ annotations: [{ type: 'fail' }, { type: 'bug', description: 'Rows past 2^24 px' }] }],
            },
          ],
        },
      ],
    };
    expect(specTestsFromList(list, () => '')[0]?.fails).toBe('Rows past 2^24 px');
  });
});

describe('an os annotation', () => {
  it('narrows the OSes of a test whose needs `requires` cannot express (Docker-only files, say)', () => {
    const list: PlaywrightList = {
      config: { rootDir: '/repo' },
      suites: [
        {
          title: 'e2e/specs/tls.spec.ts',
          file: 'e2e/specs/tls.spec.ts',
          specs: [
            {
              title: 'verify-full',
              tags: ['CONN-4'],
              file: 'e2e/specs/tls.spec.ts',
              line: 1,
              tests: [{ annotations: [{ type: 'os', description: 'Linux' }] }],
            },
          ],
        },
      ],
    };
    const [test] = specTestsFromList(list, () => '');
    expect(test?.os).toEqual(['Linux']);
    const matrix = buildMatrix({
      requirements: extractRequirements(fixture('product.md')),
      tests: test ? [test, { ...test, ids: ['CONN-1'], os: null }] : [],
      manual: [],
      perf: new Map(),
    });
    expect(matrix.rows.find((row) => row.requirement.id === 'CONN-1')?.oses).toEqual([
      'macOS',
      'Windows',
      'Linux',
    ]);
  });
});

describe('parseManualChecks', () => {
  it('reads the list of manual checks', () => {
    const checks = parseManualChecks(`
- id: CONN-6
  title: The OS secret store
  steps:
    - Save a connection with a password.
    - Look in Keychain Access.
  verified: 2026-10-12
  version: 0.1.0
  os: [macOS]
`);
    expect(checks).toEqual([
      {
        id: 'CONN-6',
        title: 'The OS secret store',
        steps: ['Save a connection with a password.', 'Look in Keychain Access.'],
        verified: '2026-10-12',
        version: '0.1.0',
        os: ['macOS'],
      },
    ]);
  });

  it('accepts an empty file', () => {
    expect(parseManualChecks('[]\n')).toEqual([]);
    expect(parseManualChecks('# nothing yet\n')).toEqual([]);
  });

  it('rejects an entry without steps, a date or a version', () => {
    expect(() =>
      parseManualChecks(
        '- id: CONN-6\n  title: x\n  steps: []\n  verified: 2026-10-12\n  version: 0.1.0\n  os: [macOS]\n',
      ),
    ).toThrow(/CONN-6.*steps/);
    expect(() =>
      parseManualChecks('- id: CONN-6\n  title: x\n  steps: [a]\n  version: 0.1.0\n  os: [macOS]\n'),
    ).toThrow(/CONN-6.*verified/);
  });
});

describe('perfBenchIds', () => {
  it('maps perf/bench/perf-<n>-*.ts files to PERF IDs', () => {
    expect(perfBenchIds(['perf-1-cold-start.ts', 'harness.ts', 'perf-9-installer-size.ts'])).toEqual(
      new Map([
        ['PERF-1', 'perf/bench/perf-1-cold-start.ts'],
        ['PERF-9', 'perf/bench/perf-9-installer-size.ts'],
      ]),
    );
  });
});

describe('buildMatrix and renderMarkdown', () => {
  const requirements = extractRequirements(fixture('product.md'));
  const matrix = buildMatrix({
    requirements,
    tests: specTestsFromList(LIST, () => SPEC_SOURCE),
    manual: [
      {
        id: 'CONN-5',
        title: 'Pageant',
        steps: ['Start Pageant.', 'Connect.'],
        verified: '2026-10-12',
        version: '0.1.0',
        os: ['Windows'],
      },
    ],
    perf: new Map([['PERF-1', 'perf/bench/perf-1-cold-start.ts']]),
  });

  it('merges specs, manual checks and benchmarks per requirement', () => {
    const conn1 = matrix.rows.find((row) => row.requirement.id === 'CONN-1');
    expect(conn1?.tests).toHaveLength(2);
    expect(conn1?.oses).toEqual(['macOS', 'Windows', 'Linux']);
    const conn5 = matrix.rows.find((row) => row.requirement.id === 'CONN-5');
    expect(conn5?.oses).toEqual(['Windows', 'Linux']);
    expect(conn5?.manual?.title).toBe('Pageant');
    expect(matrix.uncovered).toEqual(['PERF-9']);
    expect(matrix.unknownIds).toEqual([]);
  });

  it('reports tags that name no requirement', () => {
    const unknown = buildMatrix({
      requirements,
      tests: [
        {
          file: 'e2e/specs/x.spec.ts',
          line: 1,
          title: 't',
          ids: ['CONN-99'],
          requires: [],
          fails: null,
          fixme: false,
          os: null,
        },
      ],
      manual: [],
      perf: new Map(),
    });
    expect(unknown.unknownIds).toEqual(['CONN-99']);
  });

  it('does not count a fixme test as coverage', () => {
    const fixme = buildMatrix({
      requirements,
      tests: [
        {
          file: 'e2e/specs/x.spec.ts',
          line: 1,
          title: 't',
          ids: ['CONN-1'],
          requires: [],
          fails: null,
          fixme: true,
          os: null,
        },
      ],
      manual: [],
      perf: new Map(),
    });
    expect(fixme.uncovered).toContain('CONN-1');
  });

  it('names applets as the reader-facing matrix must, never by a placeholder (deploy Phase 2 plan PR 17)', () => {
    const named = buildMatrix({
      requirements: [
        {
          id: 'DEPLOY-16',
          area: 'Deploy',
          title: 'Migration SQL opens in {applet.database} as a read-only review',
          text: 'Migration SQL opens in {applet.database} as a read-only review (workflow 8).',
          phase: 2,
        },
      ],
      tests: [],
      manual: [],
      perf: new Map(),
    });
    const markdown = renderMarkdown(named);
    expect(markdown).toContain(
      `| DEPLOY-16 | Migration SQL opens in ${appletName('database')} as a read-only review |`,
    );
    expect(markdown).not.toContain('{applet.');
  });

  it('lists a later phase’s uncovered requirement as planned, not missing', () => {
    const later = buildMatrix({
      requirements: extractAppletRequirements(fixture('applet.md'), 'sites'),
      tests: [
        {
          file: 'e2e/specs/sites-branch.spec.ts',
          line: 1,
          title: 't',
          ids: ['SITES-1', 'SITES-2', 'SITES-8'],
          requires: [],
          fails: null,
          fixme: false,
          os: null,
        },
      ],
      manual: [],
      perf: new Map(),
    });
    expect(later.uncovered).toEqual(['SITES-3']);
    expect(later.planned).toEqual(['SITES-9', 'SITES-10']);
    const markdown = renderMarkdown(later);
    expect(markdown).toContain('| SITES-8 | Run branch | `sites-branch.spec.ts` (1) |');
    expect(markdown).toContain('| SITES-9 | Remove a branch site | planned (Phase 2) |  |  |');
    expect(markdown).toContain('| SITES-3 | Start, Stop and Restart a site | **missing** |');
    expect(markdown).toContain('1 missing, 2 planned for a later phase.');
  });

  it('renders the table, the expected failures and the manual steps', () => {
    const markdown = renderMarkdown(matrix);
    expect(markdown).toContain(
      '| CONN-1 | Saved connections | `connections.spec.ts` (2) | macOS, Windows, Linux |  |',
    );
    expect(markdown).toContain(
      '| PERF-1 | Cold start to an interactive welcome view | benchmark `perf/bench/perf-1-cold-start.ts` |',
    );
    expect(markdown).toMatch(/\| PERF-9 \| Installer size per platform \| \*\*missing\*\* \|/);
    // No line numbers: an edit elsewhere in a spec file must not make the matrix stale.
    expect(markdown).toContain(
      '- `e2e/specs/connections.spec.ts` servers › through ssh › ssh (CONN-5, SAFE-2): Host key prompt never shows (#90)',
    );
    expect(markdown).toContain('[CONN-5: Pageant](#manual-conn-5)');
    expect(markdown).toContain('1. Start Pageant.\n2. Connect.');
    expect(markdown).toContain('Last verified 2026-10-12 on 0.1.0 (Windows).');
    expect(renderMarkdown(matrix)).toBe(markdown);
  });
});

import { describe, expect, it } from 'vitest';

import type { ProcessTemplate, SiteFacts } from '#core/applets/sites/detect';
import { layeredTemplates, recipeFacts } from '#core/applets/sites/recipe/layers';

// Local sites design §4.3 and §10.1 (WP 13.8): a site's processes in three layers, key by key: detected, then the
// project file's recipe (null removes one), then the user's own. The recipe's php, node and docroot override what
// detection read from composer.json, .nvmrc and the folder.

const template = (key: string, argv: string[], extra: Partial<ProcessTemplate> = {}): ProcessTemplate => ({
  key,
  argv,
  enabled: true,
  takesPort: false,
  readiness: 'spawned',
  readyWithinMs: 0,
  env: {},
  ...extra,
});

const web = template('web', ['{php}', 'artisan', 'serve', '--port={port}'], {
  takesPort: true,
  readiness: 'port',
  readyWithinMs: 30_000,
  env: { PHP_CLI_SERVER_WORKERS: '4' },
});
const queue = template('queue', ['{php}', 'artisan', 'queue:listen']);
const detected = [web, queue];

describe('the process layers', () => {
  it('are detection alone without a recipe or processes of the user’s own', () => {
    expect(layeredTemplates(detected, null, {})).toEqual([
      { ...web, origin: 'detected' },
      { ...queue, origin: 'detected' },
    ]);
  });

  it('take the recipe key by key: it replaces web, removes queue and adds a manual horizon', () => {
    const layered = layeredTemplates(
      detected,
      {
        processes: {
          web: { run: ['{php}', 'artisan', 'octane:start', '--port={port}'], port: true },
          queue: null,
          horizon: { run: ['{php}', 'artisan', 'horizon'], start: 'manual' },
        },
      },
      {},
    );
    expect(layered.map((process) => process.key)).toEqual(['web', 'horizon']);
    // A replaced process keeps detection's environment and readiness time (PHP's workers, a Node folder's PORT).
    expect(layered[0]).toEqual({
      ...web,
      argv: ['{php}', 'artisan', 'octane:start', '--port={port}'],
      origin: 'project',
    });
    expect(layered[1]).toMatchObject({
      enabled: false,
      takesPort: false,
      readiness: 'spawned',
      origin: 'project',
    });
  });

  it('let the user’s own command win, with or without a port', () => {
    const layered = layeredTemplates(
      detected,
      { processes: { web: { run: ['{php}', 'artisan', 'octane:start'], port: true } } },
      {
        web: { enabled: true, preferredPort: 8200, run: ['php', 'server.php', '{port}'], port: true },
        reverb: { enabled: true, preferredPort: null, run: ['{php}', 'artisan', 'reverb:start'] },
      },
    );
    expect(layered.map((process) => [process.key, process.origin])).toEqual([
      ['web', 'personal'],
      ['queue', 'detected'],
      ['reverb', 'personal'],
    ]);
    expect(layered[0]).toMatchObject({
      argv: ['php', 'server.php', '{port}'],
      takesPort: true,
      readiness: 'port',
    });
    expect(layered[2]).toMatchObject({ takesPort: false, readiness: 'spawned', readyWithinMs: 0 });
  });
});

describe('the recipe’s facts', () => {
  const facts = { phpConstraint: '^8.2', nodeConstraint: '>=20', docroot: 'public' } as SiteFacts;

  it('override composer.json’s PHP, .nvmrc’s Node and the detected docroot', () => {
    expect(recipeFacts(facts, { php: '^8.4', node: '^22' }, 'web')).toMatchObject({
      phpConstraint: '^8.4',
      nodeConstraint: '^22',
      docroot: 'web',
    });
    expect(recipeFacts(facts, null, null)).toBe(facts);
    expect(recipeFacts(facts, { php: '^8.4' }, null)).toMatchObject({
      phpConstraint: '^8.4',
      docroot: 'public',
    });
  });
});

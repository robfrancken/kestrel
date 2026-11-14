import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MONITOR_EOL_PRODUCTS, MonitorEolItemSchema } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { parseEolAnswer, type EolData } from '#core/eol/feed';
import { judgeProject } from '#core/eol/judge';
import { floorOf, nvmrc, readProjectRuntimes, toolVersions } from '#core/eol/project';

// Monitor applet design §4.7 and MON-25: what a local Project asks of PHP and Node, from its own files (fixtures/projects),
// read only inside its folder, and judged against endoflife.date's answers as recorded on 2026-11-14
// (fixtures/endoflife). Nothing reaches the network.

const PROJECTS = fileURLToPath(new URL('./fixtures/projects/', import.meta.url));
const ENDOFLIFE = fileURLToPath(new URL('./fixtures/endoflife/', import.meta.url));
const NOW = Date.parse('2026-11-14T09:00:00.000Z');
const DATA: EolData = {
  fetchedAt: '2026-11-14T00:00:00.000Z',
  products: Object.fromEntries(
    MONITOR_EOL_PRODUCTS.map((product) => [
      product,
      parseEolAnswer(readFileSync(`${ENDOFLIFE}${product}.json`, 'utf8')),
    ]),
  ),
};

let temp: string | null = null;
afterEach(() => {
  if (temp) rmSync(temp, { recursive: true, force: true });
  temp = null;
});

describe('a Project’s runtimes', () => {
  it('takes the oldest release a constraint allows', () => {
    for (const [constraint, floor] of [
      ['^8.2', '8.2'],
      ['~8.3.0', '8.3.0'],
      ['>=8.1 <8.4', '8.1'],
      ['>=8.1, <8.4', '8.1'],
      ['^7.4 || ^8.0', '7.4'],
      ['^8.1|^8.2', '8.1'],
      ['8.3.*', '8.3'],
      ['20.x', '20'],
      ['>=v18.17.0', '18.17.0'],
      ['8.1 - 8.3', '8.1'],
      ['^8.2@dev', '8.2'],
      ['>8.1', '8.1'],
      ['^20 || >=22 <23', '20'],
    ] as const)
      expect(floorOf(constraint), constraint).toBe(floor);
    // No lower bound: any old release would do, so nothing can be said.
    for (const constraint of ['*', '<9', '', 'x', '^7.4 || *', 'dev-main'])
      expect(floorOf(constraint), constraint).toBeNull();
  });

  it('reads asdf’s and mise’s pins and .nvmrc’s versions and LTS codenames', () => {
    expect(toolVersions('# pins\nphp 8.3.14\nnodejs v22.11.0 20.18.1\nruby 3.3.6\n')).toEqual({
      php: '8.3.14',
      nodejs: '22.11.0',
    });
    expect(toolVersions('node 20\nphp system\n')).toEqual({ nodejs: '20' });
    // A codename a prototype answers to is none (security review).
    expect(nvmrc('lts/constructor')).toBeNull();
    expect([nvmrc('v20.11.1\n'), nvmrc('22'), nvmrc('lts/iron'), nvmrc('lts/*'), nvmrc('node')]).toEqual([
      '20.11.1',
      '22',
      '20',
      null,
      null,
    ]);
  });

  it('reads the constraints, composer.json’s require.php and package.json’s engines.node', async () => {
    expect(await readProjectRuntimes(path.join(PROJECTS, 'ranged'))).toEqual([
      { product: 'php', version: '8.1', origin: 'unknown', exact: false },
      { product: 'nodejs', version: '20.9', origin: 'unknown', exact: false },
    ]);
  });

  it('prefers .tool-versions’ pins, then .nvmrc, to the constraints', async () => {
    expect(await readProjectRuntimes(path.join(PROJECTS, 'pinned'))).toEqual([
      { product: 'php', version: '8.3.14', origin: 'unknown', exact: true },
      { product: 'nodejs', version: '22.11.0', origin: 'unknown', exact: true },
    ]);
    expect(await readProjectRuntimes(path.join(PROJECTS, 'nvmrc'))).toEqual([
      { product: 'nodejs', version: '22', origin: 'unknown', exact: false },
    ]);
  });

  it('leaves out what doesn’t parse, and a file that leads outside the folder', async () => {
    temp = mkdtempSync(path.join(tmpdir(), 'suite-eol-project-'));
    const root = path.join(temp, 'shop');
    cpSync(path.join(PROJECTS, 'broken'), root, { recursive: true });
    writeFileSync(path.join(root, 'composer.json'), '{ "require": { "php": "^8.2", }\n');
    expect(await readProjectRuntimes(root)).toEqual([]);

    // A link to a file outside the Project is never followed.
    writeFileSync(path.join(temp, 'elsewhere.json'), JSON.stringify({ require: { php: '^7.4' } }));
    rmSync(path.join(root, 'composer.json'));
    symlinkSync(path.join(temp, 'elsewhere.json'), path.join(root, 'composer.json'));
    expect(await readProjectRuntimes(root)).toEqual([]);
    expect(await readProjectRuntimes(path.join(temp, 'missing'))).toEqual([]);
  });

  it('judges them by upstream’s dates; only a pinned patch can be behind the latest', async () => {
    const ranged = await readProjectRuntimes(path.join(PROJECTS, 'ranged'));
    const pinned = await readProjectRuntimes(path.join(PROJECTS, 'pinned'));
    const laravel = { product: 'laravel', version: '11.30.0', origin: 'upstream', exact: true } as const;
    const items = judgeProject('shop', [laravel, ...ranged, ...pinned], DATA, NOW);
    for (const item of items) expect(MonitorEolItemSchema.parse(item)).toEqual(item);
    expect(
      items.map((item) => [item.product, item.version, item.status, item.severity, item.latest]),
    ).toEqual([
      ['php', '8.3.14', 'securityOnly', null, '8.3.36'],
      ['php', '8.1', 'ended', 'high', null],
      ['nodejs', '22.11.0', 'securityOnly', null, '22.23.5'],
      ['nodejs', '20.9', 'ended', 'high', null],
      ['laravel', '11.30.0', 'ended', 'high', '11.57.1'],
    ]);
    expect(items.every((item) => item.follows === 'upstream')).toBe(true);
    expect(items[0]?.where).toEqual({ kind: 'project', projectId: 'shop' });
    // The data off: what the Project asks for, and no dates.
    expect(judgeProject('shop', ranged, null, NOW).map((item) => [item.status, item.eolFrom])).toEqual([
      ['unknown', null],
      ['unknown', null],
    ]);
  });
});

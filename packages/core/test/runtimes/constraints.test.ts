import type { NodeRuntime, PhpRuntime } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { nodeSatisfies, phpSatisfies, pickNode, pickPhp } from '#core/runtimes/constraints';

// Local sites design §6.1: Composer constraints on major.minor, Node ranges, and the runtime a site gets.

const php = (version: string, extra: Partial<PhpRuntime> = {}): PhpRuntime => ({
  binary: `/php/${version}/bin/php`,
  version,
  source: 'homebrew',
  wrapper: null,
  usable: true,
  ...extra,
});

const node = (version: string): NodeRuntime => ({
  binary: `/node/${version}/bin/node`,
  version,
  source: 'nvm',
  wrapper: null,
  usable: true,
});

/** The versions of `versions` that satisfy `constraint`. */
const phpMatching = (
  constraint: string,
  versions = ['7.3.33', '7.4.33', '8.0.30', '8.1.2', '8.2.15', '8.3.0', '8.4.3', '9.0.0'],
) => versions.filter((version) => phpSatisfies(version, constraint));

describe('phpSatisfies', () => {
  it('matches each Composer constraint form on major.minor', () => {
    expect(phpMatching('^8.2')).toEqual(['8.2.15', '8.3.0', '8.4.3']);
    expect(phpMatching('~8.2.0')).toEqual(['8.2.15']);
    expect(phpMatching('~8.2')).toEqual(['8.2.15', '8.3.0', '8.4.3']);
    expect(phpMatching('>=8.1 <8.4')).toEqual(['8.1.2', '8.2.15', '8.3.0']);
    expect(phpMatching('>=8.1, <8.4')).toEqual(['8.1.2', '8.2.15', '8.3.0']);
    expect(phpMatching('8.2.*')).toEqual(['8.2.15']);
    expect(phpMatching('8.2')).toEqual(['8.2.15']);
    expect(phpMatching('8.2.4')).toEqual(['8.2.15']);
    expect(phpMatching('^7.4 || ^8.0')).toEqual(['7.4.33', '8.0.30', '8.1.2', '8.2.15', '8.3.0', '8.4.3']);
    expect(phpMatching('^7.4|^8.3')).toEqual(['7.4.33', '8.3.0', '8.4.3']);
    expect(phpMatching('8.1 - 8.3')).toEqual(['8.1.2', '8.2.15', '8.3.0']);
    expect(phpMatching('>= 8.3')).toEqual(['8.3.0', '8.4.3', '9.0.0']);
  });

  it('pads partial versions as Composer does, then compares on major.minor', () => {
    // >8.2 is >8.2.0, which 8.2.1 satisfies; <=8.2 is <=8.2.0, which 8.2.0 satisfies.
    expect(phpMatching('>8.2')).toEqual(['8.2.15', '8.3.0', '8.4.3', '9.0.0']);
    expect(phpMatching('<=8.2')).toEqual(['7.3.33', '7.4.33', '8.0.30', '8.1.2', '8.2.15']);
    expect(phpMatching('<8.2')).toEqual(['7.3.33', '7.4.33', '8.0.30', '8.1.2']);
  });

  it('ignores stability flags', () => {
    expect(phpMatching('^8.3@dev')).toEqual(['8.3.0', '8.4.3']);
    expect(phpMatching('>=8.3.0-RC1')).toEqual(['8.3.0', '8.4.3', '9.0.0']);
  });

  it('is satisfied by anything when there is no constraint, or one it cannot read', () => {
    for (const constraint of [null, '', '*', 'banana', '^x.y'])
      expect(phpSatisfies('7.3.33', constraint)).toBe(true);
  });
});

describe('nodeSatisfies', () => {
  const versions = ['16.20.2', '18.0.0', '18.19.1', '20.11.0', '20.11.1', '20.12.2', '21.7.3', '22.1.0'];
  const matching = (constraint: string) => versions.filter((version) => nodeSatisfies(version, constraint));

  it('matches .nvmrc and .node-version forms', () => {
    expect(matching('20')).toEqual(['20.11.0', '20.11.1', '20.12.2']);
    expect(matching('v20.11.0')).toEqual(['20.11.0']);
    expect(matching('20.11')).toEqual(['20.11.0', '20.11.1']);
    expect(matching('v20.x')).toEqual(['20.11.0', '20.11.1', '20.12.2']);
    expect(matching('20.11.0\n')).toEqual(['20.11.0']);
    expect(matching('# pinned\n22 # current\n')).toEqual(['22.1.0']);
  });

  it("matches engines.node's semver ranges", () => {
    expect(matching('>=18')).toEqual([
      '18.0.0',
      '18.19.1',
      '20.11.0',
      '20.11.1',
      '20.12.2',
      '21.7.3',
      '22.1.0',
    ]);
    expect(matching('^20')).toEqual(['20.11.0', '20.11.1', '20.12.2']);
    expect(matching('^18 || ^22')).toEqual(['18.0.0', '18.19.1', '22.1.0']);
    expect(matching('>=18.0.0 <21')).toEqual(['18.0.0', '18.19.1', '20.11.0', '20.11.1', '20.12.2']);
    expect(matching('~20.11')).toEqual(['20.11.0', '20.11.1']);
    expect(matching('>20')).toEqual(['21.7.3', '22.1.0']);
    expect(matching('<=18')).toEqual(['16.20.2', '18.0.0', '18.19.1']);
  });

  it('is no constraint for an alias such as lts/*, or anything it cannot read', () => {
    for (const constraint of [null, '', 'lts/*', 'lts/iron', 'node', 'stable', 'system', 'whatever'])
      expect(nodeSatisfies('16.20.2', constraint)).toBe(true);
  });
});

describe('pickPhp', () => {
  it('picks the highest usable runtime that satisfies the constraint', () => {
    const runtimes = [php('8.2.1'), php('8.4.3'), php('8.3.0'), php('8.4.1')];
    expect(pickPhp(runtimes, '^8.2')).toEqual({ runtime: php('8.4.3'), problem: null, closest: null });
    expect(pickPhp(runtimes, '~8.3.0')).toEqual({ runtime: php('8.3.0'), problem: null, closest: null });
    expect(pickPhp(runtimes, null)).toEqual({ runtime: php('8.4.3'), problem: null, closest: null });
  });

  it('never picks a wrapper or an unusable runtime', () => {
    const lerd = php('', { binary: '/lerd/php', source: 'path', wrapper: 'lerd', usable: false });
    const runtimes = [lerd, php('8.5.0', { usable: false }), php('8.3.0')];
    expect(pickPhp(runtimes, null).runtime).toEqual(php('8.3.0'));
    expect(pickPhp(runtimes, '^8.5')).toEqual({
      runtime: null,
      problem: 'phpMismatch',
      closest: php('8.3.0'),
    });
  });

  it('offers the closest runtime when none satisfies', () => {
    const runtimes = [php('8.2.1'), php('8.4.3')];
    expect(pickPhp(runtimes, '^8.5')).toEqual({
      runtime: null,
      problem: 'phpMismatch',
      closest: php('8.4.3'),
    });
    expect(pickPhp(runtimes, '^7.4')).toEqual({
      runtime: null,
      problem: 'phpMismatch',
      closest: php('8.2.1'),
    });
    expect(pickPhp(runtimes, '~8.3.0')).toEqual({
      runtime: null,
      problem: 'phpMismatch',
      closest: php('8.4.3'),
    });
  });

  it('is phpNotFound without a usable runtime, and phpWrapper when only wrappers exist', () => {
    expect(pickPhp([], '^8.2')).toEqual({ runtime: null, problem: 'phpNotFound', closest: null });
    expect(pickPhp([php('8.3.0', { usable: false })], null).problem).toBe('phpNotFound');
    const sail = php('', { wrapper: 'sail', usable: false });
    expect(pickPhp([sail], null)).toEqual({ runtime: null, problem: 'phpWrapper', closest: null });
  });
});

describe('pickNode', () => {
  it('picks the highest usable runtime that satisfies the range', () => {
    const runtimes = [node('18.19.1'), node('20.11.0'), node('22.1.0'), node('20.12.2')];
    expect(pickNode(runtimes, '20')).toEqual({ runtime: node('20.12.2'), problem: null, closest: null });
    expect(pickNode(runtimes, 'lts/*')).toEqual({ runtime: node('22.1.0'), problem: null, closest: null });
    expect(pickNode(runtimes, null)).toEqual({ runtime: node('22.1.0'), problem: null, closest: null });
  });

  // Phase 1 has no per-site Node choice, so a mismatch runs the closest Node rather than refusing to start.
  it('falls back to the closest runtime when none satisfies, and says so', () => {
    const runtimes = [node('18.19.1'), node('22.1.0')];
    expect(pickNode(runtimes, 'v20.11.0')).toEqual({
      runtime: node('22.1.0'),
      problem: null,
      closest: node('22.1.0'),
    });
    expect(pickNode(runtimes, '^16')).toEqual({
      runtime: node('18.19.1'),
      problem: null,
      closest: node('18.19.1'),
    });
  });

  it('is nodeNotFound without a usable runtime', () => {
    expect(pickNode([], '20')).toEqual({ runtime: null, problem: 'nodeNotFound', closest: null });
    const wrapped: NodeRuntime = { ...node('20.11.0'), wrapper: 'container', usable: false };
    expect(pickNode([wrapped], null)).toEqual({ runtime: null, problem: 'nodeNotFound', closest: null });
  });
});

import type { ProjectEnvironment } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { ProcessTemplate } from '#core/applets/sites/detect';
import {
  approvalContext,
  assignPorts,
  draftRecord,
  environmentFor,
  heldPorts,
  slugOf,
  uniqueSlug,
  withPatches,
} from '#core/applets/sites/records';
import type { SiteRecord } from '#core/store/types';

// Local sites design §4.4 and §4.5: slugs, preferred ports, the user's process switches and the environment a site
// attaches to.

const record = (extra: Partial<SiteRecord> = {}): SiteRecord => ({ ...draftRecord('/code/shop'), ...extra });

const template = (key: string, takesPort: boolean, enabled = true): ProcessTemplate => ({
  key,
  argv: ['{php}'],
  enabled,
  takesPort,
  readiness: takesPort ? 'port' : 'spawned',
  readyWithinMs: takesPort ? 30_000 : 0,
  env: {},
});

describe('slugs', () => {
  it('makes a DNS label of a name', () => {
    expect(slugOf('My Shop!')).toBe('my-shop');
    expect(slugOf('--Blog--')).toBe('blog');
    expect(slugOf('日本')).toBe('site');
    expect(slugOf('a'.repeat(60))).toHaveLength(36);
  });

  it('adds -2, -3 … for a slug another site has, but not for the site itself', () => {
    const records = [record({ id: 'a', slug: 'shop' }), record({ id: 'b', slug: 'shop-2' })];
    expect(uniqueSlug('Shop', records)).toBe('shop-3');
    expect(uniqueSlug('Shop', records, 'a')).toBe('shop');
  });
});

describe('ports', () => {
  it("collects every site's preferred ports", () => {
    const records = [
      record({
        processes: {
          web: { enabled: true, preferredPort: 8200 },
          queue: { enabled: false, preferredPort: null },
        },
      }),
      record({ processes: { web: { enabled: true, preferredPort: 8201 } } }),
    ];
    expect([...heldPorts(records)]).toEqual([8200, 8201]);
  });

  it('gives each port-taking process a free preferred port, and keeps the ones it has', () => {
    const templates = [template('web', true), template('vite', true), template('queue', false, false)];
    expect(assignPorts({}, templates, 8200, new Set([8201]))).toEqual({
      web: { enabled: true, preferredPort: 8200 },
      vite: { enabled: true, preferredPort: 8202 },
      queue: { enabled: false, preferredPort: null },
    });
    const saved = { web: { enabled: false, preferredPort: 9000 } };
    expect(assignPorts(saved, templates, 8200, new Set([9000]))).toMatchObject({
      web: { enabled: false, preferredPort: 9000 },
      vite: { preferredPort: 8200 },
    });
  });
});

describe('withPatches', () => {
  const templates = [template('web', true), template('queue', false, false)];
  const saved = {
    web: { enabled: true, preferredPort: 8200 },
    queue: { enabled: false, preferredPort: null },
  };

  it('switches processes and moves a preferred port; a process that takes no port keeps none', () => {
    expect(
      withPatches(
        saved,
        templates,
        { web: { preferredPort: 8300 }, queue: { enabled: true, preferredPort: 9 } },
        'shop',
      ),
    ).toEqual({
      web: { enabled: true, preferredPort: 8300 },
      queue: { enabled: true, preferredPort: null },
    });
  });

  it('forgets a process of the user’s own whose command is dropped', () => {
    const own = { ...template('tick', false), origin: 'personal' as const };
    const withOwn = {
      ...saved,
      tick: { enabled: true, preferredPort: null, run: ['node', 'tick.js'], port: false },
    };
    expect(withPatches(withOwn, [...templates, own], { tick: { run: null } }, 'shop')).toEqual(saved);
  });

  it('refuses a process detection does not know', () => {
    expect(() => withPatches(saved, templates, { horizon: { enabled: true } }, 'shop')).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });
});

describe('environmentFor', () => {
  const environments: ProjectEnvironment[] = [
    { key: 'prod', name: 'Production', tag: 'production' },
    { key: 'local', name: 'Local', tag: 'local' },
    { key: 'ci', name: 'CI', tag: 'testing' },
  ];

  it('takes the first environment tagged local, or the one named', () => {
    expect(environmentFor(environments, undefined)).toBe('local');
    expect(environmentFor(environments, 'ci')).toBe('ci');
  });

  it('refuses an environment a laptop site must not be, and one that does not exist', () => {
    expect(() => environmentFor(environments, 'prod')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'notLocalEnvironment' } }),
    );
    expect(() => environmentFor([environments[0]!], undefined)).toThrow(
      expect.objectContaining({ data: { reason: 'notLocalEnvironment' } }),
    );
    expect(() => environmentFor(environments, 'nope')).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });
});

describe('approvalContext', () => {
  it("asks the site's environment, else the rungs of tag local", () => {
    expect(approvalContext(record({ projectId: 'p1', environmentKey: 'local' }))).toEqual({
      projectId: 'p1',
      environmentKey: 'local',
    });
    expect(approvalContext(record({ name: 'shop' }))).toEqual({ tag: 'local', name: 'shop' });
  });
});

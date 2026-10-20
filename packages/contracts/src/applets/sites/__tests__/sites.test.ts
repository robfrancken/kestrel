import { describe, expect, it } from 'vitest';

import { CORE_METHODS, parseSettingValue } from '#contracts/index';
import { BranchNameSchema, BranchPlanRequestSchema } from '../branches';
import { SiteLogLineSchema, SITE_LOG_LINE_BYTES } from '../logs';
import { SitePatchSchema, SiteProcessPatchesSchema } from '../methods';
import { ProcessKeySchema, SiteArgvSchema, SiteSlugSchema } from '../sites';

// Local sites design §4.2–§4.3 and §9: the bounds the core relies on before it spawns anything.

describe('sites schemas', () => {
  it('takes process keys that start with a letter, at most 32 characters', () => {
    for (const key of ['web', 'vite', 'queue', 'schedule', 'dev', 'a', `a${'b'.repeat(31)}`])
      expect(ProcessKeySchema.safeParse(key).success, key).toBe(true);
    for (const key of ['', 'Web', '1web', '-web', 'web_1', 'web.1', `a${'b'.repeat(32)}`, '__proto__'])
      expect(ProcessKeySchema.safeParse(key).success, key).toBe(false);
  });

  it('takes slugs that are host-name labels', () => {
    for (const slug of ['shop', 'my-shop', 'a', 'x2', 'a'.repeat(40)])
      expect(SiteSlugSchema.safeParse(slug).success, slug).toBe(true);
    for (const slug of ['', '-shop', 'shop-', 'Shop', 'my_shop', 'shop.test', 'a'.repeat(41)])
      expect(SiteSlugSchema.safeParse(slug).success, slug).toBe(false);
  });

  it('bounds argv: 1 to 64 tokens of at most 4,096 characters, no NUL bytes', () => {
    expect(SiteArgvSchema.safeParse(['php', 'artisan', 'serve']).success).toBe(true);
    expect(SiteArgvSchema.safeParse([]).success).toBe(false);
    expect(SiteArgvSchema.safeParse(Array.from({ length: 65 }, () => 'x')).success).toBe(false);
    expect(SiteArgvSchema.safeParse(['x'.repeat(4097)]).success).toBe(false);
    expect(SiteArgvSchema.safeParse(['php', 'a\0b']).success).toBe(false);
  });

  it('patches at most 32 processes, with ports from 1024', () => {
    expect(SiteProcessPatchesSchema.safeParse({ web: { enabled: false, preferredPort: 8201 } }).success).toBe(
      true,
    );
    expect(SiteProcessPatchesSchema.safeParse({ web: { preferredPort: 80 } }).success).toBe(false);
    expect(SiteProcessPatchesSchema.safeParse({ web: { argv: ['sh'] } }).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`p${i}`, { enabled: true }]));
    expect(SiteProcessPatchesSchema.safeParse(many).success).toBe(false);
    expect(SitePatchSchema.safeParse({ rootPath: '/elsewhere' }).success).toBe(false);
  });

  it('caps a log line at 8 KB, and a page at 2,000 lines (500 by default)', () => {
    expect(
      SiteLogLineSchema.safeParse({ offset: 0, text: 'x'.repeat(SITE_LOG_LINE_BYTES + 1) }).success,
    ).toBe(false);
    const read = CORE_METHODS['sites.logs.read'].params;
    expect(read.parse({ siteId: 's1', process: 'web' }).limit).toBe(500);
    expect(read.safeParse({ siteId: 's1', process: 'web', limit: 2001 }).success).toBe(false);
    expect(read.safeParse({ siteId: 's1', process: 'web', before: -1 }).success).toBe(false);
  });

  it('refuses branch names that could be read as options or hide characters', () => {
    for (const name of ['feature/x', 'pr-42', 'refs/pull/42/head', 'release-1.2'])
      expect(BranchNameSchema.safeParse(name).success, name).toBe(true);
    for (const name of ['', '-b', '--upload-pack=sh', 'a b', 'a\tb', 'a\u0000b', 'a\u007fb', 'x'.repeat(257)])
      expect(BranchNameSchema.safeParse(name).success, JSON.stringify(name)).toBe(false);
  });

  it('plans one of three kinds, with an optional pull request on create', () => {
    expect(
      BranchPlanRequestSchema.safeParse({
        kind: 'create',
        projectId: 'p1',
        branch: 'pr-42',
        remoteRef: 'refs/pull/42/head',
        pullRequest: { number: 42, author: 'bob', fork: true },
      }).success,
    ).toBe(true);
    expect(BranchPlanRequestSchema.safeParse({ kind: 'resetDatabase', siteId: 's1' }).success).toBe(true);
    expect(BranchPlanRequestSchema.safeParse({ kind: 'remove', siteId: 's1' }).success).toBe(true);
    expect(BranchPlanRequestSchema.safeParse({ kind: 'drop', siteId: 's1' }).success).toBe(false);
    expect(
      BranchPlanRequestSchema.safeParse({ kind: 'create', projectId: 'p1', branch: 'x', database: 'clone' })
        .success,
    ).toBe(false);
  });

  it('keeps the base port clear of privileged ports and of the top of the range', () => {
    expect(parseSettingValue('sites.basePort', 8200)).toBe(8200);
    for (const port of [80, 1023, 64_001, 8200.5])
      expect(() => parseSettingValue('sites.basePort', port), String(port)).toThrow();
  });
});

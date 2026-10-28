import { describe, expect, it } from 'vitest';

import { CORE_EVENTS, CORE_METHODS, parseSettingValue } from '#contracts/index';
import {
  BranchEnvChangeSchema,
  BranchNameSchema,
  BranchPlanRequestSchema,
  BranchPlanSchema,
  BranchPullRequestSchema,
  BRANCH_STEPS,
  BRANCH_WARNINGS,
  hasUrlCredentials,
  isUntrustedBranchRun,
  MAX_BRANCH_REFS,
  RemoteRefSchema,
} from '../branches';
import { SiteLogLineSchema, SITE_LOG_LINE_BYTES } from '../logs';
import { SitePatchSchema, SiteProcessPatchesSchema } from '../methods';
import {
  ProcessKeySchema,
  SITES_REASONS,
  SiteArgvSchema,
  SiteRuntimeSchema,
  SiteSlugSchema,
  SitesReasonDataSchema,
} from '../sites';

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

  it("refuses what git's check-ref-format refuses, options and refspecs", () => {
    for (const name of ['feature/x', 'pr-42', 'release-1.2', 'user@feature', 'a.b/c', 'fix-#12'])
      expect(BranchNameSchema.safeParse(name).success, name).toBe(true);
    const refused = [
      '',
      '-b',
      '--upload-pack=sh',
      '+refs/x',
      'refs/pull/1/head:refs/heads/main',
      'a..b',
      'a.lock',
      'a/b.lock/c',
      '@',
      'a@{1}',
      'a~1',
      'a^',
      'a?',
      'a*',
      'a[b',
      'a\\b',
      'a//b',
      '/a',
      'a/',
      'a.',
      '.a',
      'a/.b',
      'a b',
      'a\tb',
      'a\u0000b',
      'a\u007fb',
      'x'.repeat(257),
    ];
    for (const name of refused)
      expect(BranchNameSchema.safeParse(name).success, JSON.stringify(name)).toBe(false);
  });

  it("suggests at most 500 local and 500 of origin's branches, each a branch name", () => {
    const refs = CORE_METHODS['sites.branches.refs'];
    expect(refs.params.safeParse({ projectId: 'p1' }).success).toBe(true);
    expect(refs.params.safeParse({}).success).toBe(false);
    expect(refs.result.safeParse({ local: ['main', 'feature/x'], remote: ['release-1.2'] }).success).toBe(
      true,
    );
    expect(refs.result.safeParse({ local: [], remote: [] }).success).toBe(true);
    for (const name of ['-b', '--upload-pack=sh', 'a..b', '+refs/x', 'refs/pull/1/head:refs/heads/main']) {
      expect(refs.result.safeParse({ local: [name], remote: [] }).success, name).toBe(false);
      expect(refs.result.safeParse({ local: [], remote: [name] }).success, name).toBe(false);
    }
    const many = Array.from({ length: MAX_BRANCH_REFS + 1 }, (_, i) => `b${i}`);
    expect(refs.result.safeParse({ local: many, remote: [] }).success).toBe(false);
    expect(refs.result.safeParse({ local: [], remote: many }).success).toBe(false);
    expect(refs.result.safeParse({ local: many.slice(1), remote: many.slice(1) }).success).toBe(true);
  });

  it("fetches only a pull request's head or a branch", () => {
    for (const ref of [
      'refs/pull/1/head',
      'refs/pull/128/head',
      'refs/heads/main',
      'refs/heads/feature/x',
      // Review Phase 3 plan §6.6: a GitLab merge request's head.
      'refs/merge-requests/12/head',
    ])
      expect(RemoteRefSchema.safeParse(ref).success, ref).toBe(true);
    for (const ref of [
      '+refs/pull/1/head:refs/heads/release',
      'refs/pull/1/head:refs/heads/main',
      '+refs/pull/1/head',
      'refs/pull/0/head',
      'refs/pull/1/merge',
      'refs/merge-requests/0/head',
      'refs/merge-requests/12/merge',
      '+refs/merge-requests/12/head:refs/heads/main',
      'refs/tags/v1',
      'refs/heads/',
      'refs/heads/a..b',
      'refs/heads/a.lock',
      'main',
    ])
      expect(RemoteRefSchema.safeParse(ref).success, ref).toBe(false);
  });

  it("takes a pull request's author, bots included", () => {
    for (const author of ['bob', 'dependabot[bot]', 'renovate[bot]', 'first.last'])
      expect(BranchPullRequestSchema.safeParse({ number: 1, author, fork: false }).success, author).toBe(
        true,
      );
    for (const author of ['@bob', '[bot]', 'bob[bot][bot]', 'bob[x]', 'a b'])
      expect(BranchPullRequestSchema.safeParse({ number: 1, author, fork: false }).success, author).toBe(
        false,
      );
  });

  it("pins a pull request's head to a full lowercase SHA-1, when the caller sends one", () => {
    const pullRequest = (headSha?: string) =>
      BranchPullRequestSchema.safeParse({
        number: 1,
        author: 'bob',
        fork: true,
        ...(headSha ? { headSha } : {}),
      }).success;
    expect(pullRequest()).toBe(true);
    expect(pullRequest('0123456789abcdef0123456789abcdef01234567')).toBe(true);
    for (const headSha of [
      '0123456789ABCDEF0123456789ABCDEF01234567',
      '0123456789abcdef0123456789abcdef0123456',
      '0123456789abcdef0123456789abcdef012345678',
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      'g123456789abcdef0123456789abcdef01234567',
      'HEAD',
    ])
      expect(pullRequest(headSha), headSha).toBe(false);
  });

  it("treats a fork's pull request, and a pull request ref that doesn't say fork: false, as untrusted", () => {
    const pr = (fork: boolean) => ({ number: 7, author: 'bob', fork });
    expect(isUntrustedBranchRun({ remoteRef: 'refs/pull/7/head', pullRequest: pr(true) })).toBe(true);
    expect(isUntrustedBranchRun({ remoteRef: 'refs/pull/7/head' })).toBe(true);
    expect(isUntrustedBranchRun({ remoteRef: 'refs/merge-requests/7/head' })).toBe(true);
    expect(isUntrustedBranchRun({ remoteRef: 'refs/merge-requests/7/head', pullRequest: pr(false) })).toBe(
      false,
    );
    expect(isUntrustedBranchRun({ remoteRef: 'refs/heads/feature', pullRequest: pr(true) })).toBe(true);
    expect(isUntrustedBranchRun({ remoteRef: 'refs/pull/7/head', pullRequest: pr(false) })).toBe(false);
    expect(isUntrustedBranchRun({ remoteRef: 'refs/heads/feature' })).toBe(false);
    expect(isUntrustedBranchRun({})).toBe(false);
  });

  it('warns when secrets were withheld and when the database host differs', () => {
    expect(BRANCH_WARNINGS).toContain('secretsWithheld');
    expect(BRANCH_WARNINGS).toContain('dbHostMismatch');
  });

  it('shows no value for a masked .env row, and masks secrets and URLs with a password', () => {
    const row = (key: string, from: string | null, to: string | null, masked: boolean) =>
      BranchEnvChangeSchema.safeParse({ key, from, to, masked }).success;
    expect(row('APP_URL', 'https://shop.test', 'http://x.shop.localhost:8180', false)).toBe(true);
    expect(row('DB_PASSWORD', null, null, true)).toBe(true);
    expect(row('DB_PASSWORD', 'secret', 'secret', true)).toBe(false);
    expect(row('DB_PASSWORD', 'secret', 'secret', false)).toBe(false);
    expect(row('DATABASE_URL', 'mysql://shop:secret@127.0.0.1/shop', null, false)).toBe(false);
    expect(row('REDIS_URL', 'redis://:secret@127.0.0.1:6379', null, false)).toBe(false);
    expect(row('DATABASE_URL', 'mysql://127.0.0.1/shop', 'mysql://127.0.0.1/shop_x', false)).toBe(true);
    expect(hasUrlCredentials('https://user@example.com')).toBe(false);
  });

  it('caps log events and pages in UTF-8 bytes, not characters', () => {
    const event = CORE_EVENTS['sites.log'].payload;
    const at = { siteId: 's1', process: 'web', end: 0, reset: false };
    const wide = '€'.repeat(3000); // 9,000 bytes in UTF-8: over the 8 KB line cap
    expect(event.safeParse({ ...at, lines: [{ offset: 0, text: wide }] }).success).toBe(false);
    const line = { offset: 0, text: 'x'.repeat(8000) };
    expect(event.safeParse({ ...at, lines: Array(8).fill(line) }).success).toBe(true);
    expect(event.safeParse({ ...at, lines: Array(9).fill(line) }).success).toBe(false);
    expect(event.safeParse({ ...at, lines: Array(1001).fill({ offset: 0, text: '' }) }).success).toBe(false);
  });

  it('tells progress apart by site, and caps per-process records at 32', () => {
    const progress = CORE_EVENTS['sites.branches.progress'].payload;
    expect(progress.safeParse({ runId: 'r1', step: 'migrate', state: 'running' }).success).toBe(false);
    expect(progress.safeParse({ runId: 'r1', siteId: 's1', step: 'setup.2', state: 'done' }).success).toBe(
      true,
    );
    const stopped = {
      state: 'stopped',
      pid: null,
      port: null,
      since: null,
      restarts: 0,
      exitCode: null,
      problem: null,
      logPath: '/x',
    };
    const processes = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, stopped]));
    expect(SiteRuntimeSchema.safeParse({ state: 'stopped', processes: processes(32) }).success).toBe(true);
    expect(SiteRuntimeSchema.safeParse({ state: 'stopped', processes: processes(33) }).success).toBe(false);
  });

  it('plans one of four kinds, with an optional pull request on create and update', () => {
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
    // Review Phase 2 plan §1.2 item 1: a running branch site moves to the head the user reviewed (WP 13.x, PR 8).
    const headSha = 'b'.repeat(40);
    expect(
      BranchPlanRequestSchema.safeParse({
        kind: 'update',
        siteId: 's1',
        pullRequest: { number: 42, author: 'bob', fork: true, headSha },
      }).success,
    ).toBe(true);
    expect(BranchPlanRequestSchema.safeParse({ kind: 'update', siteId: 's1' }).success).toBe(true);
    expect(BranchPlanRequestSchema.safeParse({ kind: 'update', siteId: 's1', branch: 'pr-42' }).success).toBe(
      false,
    );
    expect(BRANCH_STEPS).toEqual(expect.arrayContaining(['checkout', 'restart']));
    expect(BranchPlanSchema.shape.kind.options).toEqual(['create', 'resetDatabase', 'remove', 'update']);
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

describe('sites reasons (2.37.0, 02 §5.an)', () => {
  it('names a branch database a copy would replace (targetExists)', () => {
    expect(SITES_REASONS).toContain('targetExists');
    expect(SitesReasonDataSchema.parse({ reason: 'targetExists' })).toEqual({ reason: 'targetExists' });
    expect(SitesReasonDataSchema.safeParse({ reason: 'exists' }).success).toBe(false);
  });
});

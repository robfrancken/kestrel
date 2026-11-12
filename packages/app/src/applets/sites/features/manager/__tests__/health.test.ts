import type { Site, SiteCheck } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  browserUrl,
  checksPassing,
  checkTestId,
  checkText,
  firstIssue,
  KEY_GENERATE,
  localhostFailed,
  rungAction,
  shownChecks,
  siteNotice,
} from '../composables/health';

// The health ladder's rules (local sites design §10.4): which rungs show, which one is marked first with its single
// action, and when Open in browser takes the direct loopback URL instead of the *.localhost one.

const check = (
  id: SiteCheck['id'],
  state: SiteCheck['state'],
  extra: Partial<SiteCheck> = {},
): SiteCheck => ({
  id,
  process: null,
  state,
  problem: null,
  values: {},
  action: null,
  ...extra,
});

describe('the ladder', () => {
  it('names each rung, with the process for a port', () => {
    expect(checkTestId(check('vendor', 'ok'))).toBe('sites.health.vendor');
    expect(checkTestId(check('port', 'ok', { process: 'web' }))).toBe('sites.health.port.web');
  });

  it('marks the first rung that is neither ok nor skipped', () => {
    const rungs = [
      check('folder', 'ok'),
      check('windowsPath', 'skipped'),
      check('vendor', 'problem', { problem: 'vendorMissing', action: 'composerInstall' }),
      check('appKey', 'problem', { problem: 'appKeyMissing' }),
    ];
    expect(firstIssue(rungs)?.id).toBe('vendor');
    expect(firstIssue([check('folder', 'ok'), check('appUrl', 'warning')])?.id).toBe('appUrl');
    expect(firstIssue([check('folder', 'ok'), check('router', 'skipped')])).toBeNull();
  });

  it('hides skipped rungs, but keeps the migrations rung for a Laravel site so it can be checked', () => {
    const rungs = [check('folder', 'ok'), check('windowsPath', 'skipped'), check('migrations', 'skipped')];
    expect(shownChecks(rungs, 'laravel').map((rung) => rung.id)).toEqual(['folder', 'migrations']);
    expect(shownChecks(rungs, 'php').map((rung) => rung.id)).toEqual(['folder']);
  });

  it("gives a rung the core's fix, and an empty APP_KEY the command to copy, never run", () => {
    expect(rungAction(check('vendor', 'problem', { action: 'composerInstall' }))).toEqual({
      kind: 'fix',
      action: 'composerInstall',
    });
    expect(rungAction(check('appKey', 'problem', { problem: 'appKeyMissing' }))).toEqual({
      kind: 'copy',
      text: KEY_GENERATE,
    });
    expect(KEY_GENERATE).toBe('php artisan key:generate');
    expect(rungAction(check('appUrl', 'warning'))).toBeNull();
  });

  it("says a problem in the problem's own words, else the rung's for its state", () => {
    const t = (key: string, values?: Record<string, unknown>) => `${key} ${JSON.stringify(values ?? {})}`;
    expect(checkText(t, check('vendor', 'problem', { problem: 'vendorMissing' }))).toMatch(
      /^sites\.problem\.vendorMissing /,
    );
    expect(checkText(t, check('php', 'ok', { values: { version: '8.4.3', constraint: '^8.3' } }))).toMatch(
      /^sites\.check\.php\.ok /,
    );
    expect(checkText(t, check('php', 'ok', { values: { version: '8.4.3' } }))).toMatch(
      /^sites\.check\.php\.okPlain /,
    );
    expect(checkText(t, check('port', 'ok', { process: 'web', values: { port: 8201 } }))).toContain(
      '"process":"web"',
    );
  });
});

describe('Open in browser', () => {
  const site = { url: 'http://shop.localhost:8180', directUrl: 'http://127.0.0.1:8201' } as Site;

  it('opens the *.localhost URL, or the direct one when this computer can’t resolve *.localhost', () => {
    expect(browserUrl(site, false)).toBe('http://shop.localhost:8180');
    expect(browserUrl(site, true)).toBe('http://127.0.0.1:8201');
    expect(browserUrl({ ...site, url: null, directUrl: null }, true)).toBeNull();
  });

  it('knows the lookup failed from the localhostNames rung', () => {
    expect(localhostFailed([check('localhostNames', 'warning', { problem: 'localhostNotResolved' })])).toBe(
      true,
    );
    expect(localhostFailed([check('localhostNames', 'ok')])).toBe(false);
    expect(localhostFailed([check('localhostNames', 'skipped')])).toBe(false);
  });
});

describe('the site page (UI-6)', () => {
  it('counts the checks that pass among those run, leaving out the skipped ones', () => {
    expect(checksPassing([check('php', 'ok'), check('env', 'ok'), check('migrations', 'skipped')])).toEqual({
      ok: 2,
      total: 2,
    });
    expect(checksPassing([check('php', 'ok'), check('appUrl', 'warning')])).toEqual({ ok: 1, total: 2 });
  });

  it('shows one notice: a missing folder first, then the first issue, then the hosts file', () => {
    const issue = check('appUrl', 'warning');
    expect(siteNotice({ missing: true }, issue, 'shop.test')).toEqual({ kind: 'missing' });
    expect(siteNotice({ missing: false }, issue, 'shop.test')).toEqual({ kind: 'issue', check: issue });
    expect(siteNotice({ missing: false }, null, 'shop.test')).toEqual({ kind: 'hosts', name: 'shop.test' });
    expect(siteNotice({ missing: false }, null, null)).toBeNull();
  });
});

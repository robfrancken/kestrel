import { brand } from '@suite/brand';
import { DEFAULT_GITLAB_HOST, suiteError, type AccountKind } from '@suite/contracts';
import { isLoopback } from '@suite/egress';

import type { HostRule } from '../egress/owners';

// Review design §3.2 and §3.12: where an account's host lives. github.com signs in on github.com and serves its API
// on api.github.com; an Enterprise Server host serves both on itself (API under /api/v3); GitHub Enterprise Cloud with
// data residency (<sub>.ghe.com) signs in on <sub>.ghe.com and serves its API on api.<sub>.ghe.com. HTTPS on 443 only.
// Review Phase 3 plan §3.3.1: a GitLab host (gitlab.com, self-managed, Dedicated) serves both on itself, the API under
// /api/v4, with one rule.

export interface HostEndpoints {
  /** The device flow and token refresh: `${web}/login/…`. */
  web: string;
  /** The REST API root: `${api}/user`. */
  api: string;
  /** The egress rules a signed-in account keeps (§3.12). */
  rules: HostRule[];
}

const https = (host: string): HostRule => ({ host, port: 443, protocol: 'https' });

/** What the fake GitHub's device flow approves (test/fake-github). */
const TEST_CLIENT_ID = 'Iv1.test';
/** What the fake GitLab's device grant approves (test/fake-gitlab). */
const TEST_GITLAB_CLIENT_ID = 'gl.test';

let testBase: string | null = null;
let testGitLab: string | null = null;

/** A fake's base URL: plain http on a loopback address, or INVALID_INPUT, so no setting sends tokens elsewhere. */
function loopbackBase(url: string | null, fake: string): string | null {
  if (url === null) return null;
  const parsed = URL.parse(url);
  if (parsed?.protocol !== 'http:' || !isLoopback(parsed.hostname))
    throw suiteError('INVALID_INPUT', `${fake} must be an http URL on a loopback address`);
  return url.replace(/\/+$/, '');
}

/**
 * Test builds only (SUITE_TEST=1, apps/desktop's core entry) and tests outside Electron: github.com is served by the
 * fake GitHub at `url` (test/fake-github). Throws unless `url` is plain http on a loopback address, so no setting can
 * send github.com's tokens to another machine. Null switches it off.
 */
export function useTestGitHub(url: string | null): void {
  testBase = loopbackBase(url, 'The fake GitHub');
}

/** The same for gitlab.com and the fake GitLab (test/fake-gitlab), its API under `${url}/api/v4`. */
export function useTestGitLab(url: string | null): void {
  testGitLab = loopbackBase(url, 'The fake GitLab');
}

/** A fake's endpoints: the web side at `base`, the API at `api`, one rule for its loopback port. */
function served(base: string, api: string): HostEndpoints {
  const { hostname, port } = new URL(base);
  return { web: base, api, rules: [{ host: hostname, port: Number(port), protocol: 'https' }] };
}

export function hostEndpoints(host: string, kind: AccountKind = 'github'): HostEndpoints {
  if (kind === 'gitlab') {
    if (testGitLab !== null && host === DEFAULT_GITLAB_HOST)
      return served(testGitLab, `${testGitLab}/api/v4`);
    return { web: `https://${host}`, api: `https://${host}/api/v4`, rules: [https(host)] };
  }
  if (testBase !== null && host === 'github.com') return served(testBase, testBase);
  if (host === 'github.com')
    return {
      web: 'https://github.com',
      api: 'https://api.github.com',
      rules: [https(host), https('api.github.com')],
    };
  if (host.endsWith('.ghe.com'))
    return { web: `https://${host}`, api: `https://api.${host}`, rules: [https(host), https(`api.${host}`)] };
  return { web: `https://${host}`, api: `https://${host}/api/v3`, rules: [https(host)] };
}

/**
 * Whether `url` is a page on the host's web side: a device flow's verification page, a pull request's html_url. The
 * UI shows and opens these, so a host can't point one elsewhere, nor at a user name and password.
 */
export function isHostPage(host: string, url: string, kind: AccountKind = 'github'): boolean {
  const page = URL.parse(url);
  if (page === null || page.username !== '' || page.password !== '') return false;
  // In tests the fake GitHub serves github.com's sign-in pages on loopback, and its links name github.com itself.
  const origins = [`https://${host}`, hostEndpoints(host, kind).web].map((base) => URL.parse(base)?.origin);
  return origins.includes(page.origin);
}

/**
 * The client ID a device flow uses when the user gives none: on github.com, the project's App from brand.json (§3.2,
 * RV1), which stays empty until the maintainer registers it (§7); elsewhere none (''). Without one the device flow
 * needs an organisation's own App, or a token.
 */
export function defaultClientId(host: string, kind: AccountKind = 'github'): string {
  // Review Phase 3 plan §3.3.2 (Q11): gitlab.com's own application arrives with the maintainer's brand.json change;
  // until then GitLab signs in with an organisation's application, or a token.
  if (kind === 'gitlab')
    return host === DEFAULT_GITLAB_HOST && testGitLab !== null ? TEST_GITLAB_CLIENT_ID : '';
  if (host !== 'github.com') return '';
  return testBase !== null ? TEST_CLIENT_ID : brand.github.appClientId;
}

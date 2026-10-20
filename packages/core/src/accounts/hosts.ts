import { brand } from '@suite/brand';
import { suiteError } from '@suite/contracts';
import { isLoopback } from '@suite/egress';

import type { HostRule } from '../egress/owners';

// Review design §3.2 and §3.12: where an account's host lives. github.com signs in on github.com and serves its API
// on api.github.com; an Enterprise Server host serves both on itself (API under /api/v3); GitHub Enterprise Cloud with
// data residency (<sub>.ghe.com) signs in on <sub>.ghe.com and serves its API on api.<sub>.ghe.com. HTTPS on 443 only.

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

let testBase: string | null = null;

/**
 * Test builds only (SUITE_TEST=1, apps/desktop's core entry) and tests outside Electron: github.com is served by the
 * fake GitHub at `url` (test/fake-github). Throws unless `url` is plain http on a loopback address, so no setting can
 * send github.com's tokens to another machine. Null switches it off.
 */
export function useTestGitHub(url: string | null): void {
  if (url !== null) {
    const parsed = URL.parse(url);
    if (parsed?.protocol !== 'http:' || !isLoopback(parsed.hostname))
      throw suiteError('INVALID_INPUT', 'The fake GitHub must be an http URL on a loopback address');
  }
  testBase = url === null ? null : url.replace(/\/+$/, '');
}

export function hostEndpoints(host: string): HostEndpoints {
  if (testBase !== null && host === 'github.com') {
    const { hostname, port } = new URL(testBase);
    return {
      web: testBase,
      api: testBase,
      rules: [{ host: hostname, port: Number(port), protocol: 'https' }],
    };
  }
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
export function isHostPage(host: string, url: string): boolean {
  const page = URL.parse(url);
  if (page === null || page.username !== '' || page.password !== '') return false;
  // In tests the fake GitHub serves github.com's sign-in pages on loopback, and its links name github.com itself.
  const origins = [`https://${host}`, hostEndpoints(host).web].map((base) => URL.parse(base)?.origin);
  return origins.includes(page.origin);
}

/**
 * The client ID a device flow uses when the user gives none: on github.com, the project's App from brand.json (§3.2,
 * RV1), which stays empty until the maintainer registers it (§7); elsewhere none (''). Without one the device flow
 * needs an organisation's own App, or a token.
 */
export function defaultClientId(host: string): string {
  if (host !== 'github.com') return '';
  return testBase !== null ? TEST_CLIENT_ID : brand.github.appClientId;
}

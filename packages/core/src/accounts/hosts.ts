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

/**
 * The client ID of the GitHub App the project registers on github.com (§3.2, RV1). Empty until the maintainer registers
 * it and adds it to brand.json (§7): until then the device flow needs an organisation's own App, or a token.
 */
const APP_CLIENT_ID = '';
/** What the fake GitHub's device flow approves (test/fake-github). */
const TEST_CLIENT_ID = 'Iv1.test';

let testBase: string | null = null;

/**
 * Test builds only (SUITE_TEST=1, apps/desktop's core entry) and tests outside Electron: github.com is served by the
 * fake GitHub at `url` (test/fake-github), a loopback address. Null switches it off.
 */
export function useTestGitHub(url: string | null): void {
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

/** The client ID a device flow uses when the user gives none: the project's App on github.com, else none (''). */
export function defaultClientId(host: string): string {
  if (host !== 'github.com') return '';
  return testBase !== null ? TEST_CLIENT_ID : APP_CLIENT_ID;
}

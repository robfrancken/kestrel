import { afterEach, describe, expect, it } from 'vitest';

import { startFakeGitHub, type FakeGitHub } from '../src';

// The fake GitHub's own promises, which the core's and the contract suites rely on: it tells the kinds of credential
// apart, records them without the credential, and runs the device flow.

let github: FakeGitHub | undefined;
afterEach(() => github?.close());

const start = async () => (github = await startFakeGitHub());

describe('the fake GitHub', () => {
  it('records the kind of credential a request carried, never the credential', async () => {
    const fake = await start();
    const res = await fetch(`${fake.url}/user`, { headers: { authorization: 'Bearer ghp_secret' } });
    expect(res.status).toBe(200);
    expect(fake.requests).toMatchObject([{ method: 'GET', path: '/user', auth: 'pat' }]);
    expect(JSON.stringify(fake.requests)).not.toContain('ghp_secret');
  });

  it('refuses a missing, bad or unknown credential with a 401', async () => {
    const fake = await start();
    const refused: Record<string, string>[] = [
      {},
      { authorization: 'Bearer bad_token' },
      { authorization: 'Bearer ghu_unknown' },
    ];
    for (const headers of refused) expect((await fetch(`${fake.url}/user`, { headers })).status).toBe(401);
  });

  it('issues an App user token through the device flow, and refuses it once expired', async () => {
    const fake = await start();
    const post = async (path: string, body: Record<string, string>) =>
      (await (
        await fetch(`${fake.url}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json()) as Record<string, string>;
    const { device_code } = await post('/login/device/code', { client_id: 'Iv1.ok' });
    const { access_token } = await post('/login/oauth/access_token', {
      client_id: 'Iv1.ok',
      device_code: device_code!,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    const user = () => fetch(`${fake.url}/user`, { headers: { authorization: `Bearer ${access_token}` } });
    expect((await user()).status).toBe(200);
    expect(fake.requests.at(-1)?.auth).toBe('app');
    fake.expireAccessTokens();
    expect((await user()).status).toBe(401);
  });
});

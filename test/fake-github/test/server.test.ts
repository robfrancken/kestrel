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

// Review Phase 2 (plan §3.9, PR 2): the reads the re-test, preflight and gate code makes, served from the same
// fixtures as the mock, and the posts landing where those reads see them.
describe('the fake GitHub, Phase 2', () => {
  const sha = (prefix: string) => prefix.padEnd(40, '0');
  const pat = { authorization: 'Bearer ghp_phase2' };
  const getJson = async (fake: FakeGitHub, path: string, headers: Record<string, string> = pat) => {
    const res = await fetch(`${fake.url}${path}`, { headers });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> & unknown[] };
  };
  /** An App user token from the device flow, with `clientId` as the App. */
  async function appToken(fake: FakeGitHub, clientId = 'Iv1.test'): Promise<Record<string, string>> {
    const post = async (path: string, body: Record<string, string>) =>
      (await (
        await fetch(`${fake.url}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json()) as Record<string, string>;
    const { device_code } = await post('/login/device/code', { client_id: clientId });
    const { access_token } = await post('/login/oauth/access_token', {
      client_id: clientId,
      device_code: device_code!,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    return { authorization: `Bearer ${access_token}`, 'content-type': 'application/json' };
  }

  it('compares two commits: ahead with its files, identical, and 404 for a pair it never saw', async () => {
    const fake = await start();
    const { status, body } = await getJson(
      fake,
      `/repos/acme/shop/compare/${sha('5c4d3e2')}...${sha('9b8e7d1')}?per_page=1`,
    );
    expect(status).toBe(200);
    expect(body).toMatchObject({ status: 'ahead', ahead_by: 2, behind_by: 0 });
    expect((body['files'] as { filename: string }[]).map((f) => f.filename)).toEqual([
      'app/Refunds/Totals.php',
      'app/Tax/Vat.php',
    ]);
    expect((body['commits'] as unknown[]).length).toBeLessThanOrEqual(1);
    const same = await getJson(fake, `/repos/acme/shop/compare/${sha('9b8e7d1')}...${sha('9b8e7d1')}`);
    expect(same.body).toMatchObject({ status: 'identical', ahead_by: 0, files: [] });
    expect((await getJson(fake, `/repos/acme/shop/compare/${sha('1')}...${sha('2')}`)).status).toBe(404);
  });

  it("reads a pull request's state: merged #120 with its merge commit, open #128 without one", async () => {
    const fake = await start();
    expect((await getJson(fake, '/repos/acme/shop/pulls/120')).body).toMatchObject({
      state: 'closed',
      merged: true,
      merge_commit_sha: sha('e1e2e3f'),
      head: { sha: sha('7e7e7e1') },
    });
    expect((await getJson(fake, '/repos/acme/shop/pulls/128')).body).toMatchObject({
      state: 'open',
      merged: false,
      merge_commit_sha: null,
    });
    // Merged pull requests aren't open: the list leaves them out.
    const open = await getJson(fake, '/repos/acme/shop/pulls?state=open');
    expect(open.body.map((p) => (p as { number: number }).number)).not.toContain(120);
  });

  it("reads a branch's rulesets and its classic protection as a reader sees them", async () => {
    const fake = await start();
    const rules = (await getJson(fake, '/repos/acme/docs/rules/branches/main')).body as unknown as {
      type: string;
      parameters: Record<string, unknown>;
    }[];
    expect(rules.map((rule) => rule.type)).toEqual(['pull_request', 'required_status_checks']);
    expect(rules[0]?.parameters).toMatchObject({
      required_approving_review_count: 1,
      dismiss_stale_reviews_on_push: true,
    });
    expect(rules[1]?.parameters['required_status_checks']).toEqual([{ context: 'QA', integration_id: 4242 }]);
    expect((await getJson(fake, '/repos/acme/shop/rules/branches/main')).body).toEqual([]);
    const docs = await getJson(fake, '/repos/acme/docs/branches/main');
    expect(docs.body).toMatchObject({
      name: 'main',
      commit: { sha: expect.stringMatching(/^[0-9a-f]{40}$/) as string },
      protected: true,
      protection: {
        required_status_checks: { checks: [{ context: 'QA', app_id: expect.any(Number) as number }] },
      },
    });
    const shop = await getJson(fake, '/repos/acme/shop/branches/main');
    expect(shop.body).toMatchObject({ commit: { sha: sha('e1e2e3f') }, protected: false });
    // release/1.x's protection is hidden from this reader; a branch with a slash is read whole.
    const release = await getJson(fake, '/repos/acme/shop/branches/release/1.x');
    expect(release.status).toBe(200);
    expect(release.body).not.toHaveProperty('protected');
    expect(release.body).not.toHaveProperty('protection');
    expect((await getJson(fake, '/repos/acme/shop/branches/nope')).status).toBe(404);
  });

  it('names the pull requests a commit belongs to', async () => {
    const fake = await start();
    const numbers = async (commit: string) =>
      (await getJson(fake, `/repos/acme/shop/commits/${sha(commit)}/pulls`)).body.map(
        (p) => (p as { number: number }).number,
      );
    expect(await numbers('e1e2e3f')).toEqual([120]);
    expect(await numbers('7e7e7e0')).toEqual([120]);
    expect(await numbers('3f2a1c0')).toEqual([128]);
    expect(await numbers('d0d1d2d')).toEqual([]);
  });

  it("lists check runs by name with their App, and the base marker of this App's", async () => {
    const fake = await start();
    const runs = async (commit: string) =>
      (await getJson(fake, `/repos/acme/shop/commits/${sha(commit)}/check-runs?check_name=QA&filter=latest`))
        .body as unknown as { total_count: number; check_runs: Record<string, unknown>[] };
    const ours = await runs('7e7e7e1');
    expect(ours.total_count).toBe(1);
    expect(ours.check_runs[0]).toMatchObject({
      name: 'QA',
      head_sha: sha('7e7e7e1'),
      status: 'completed',
      conclusion: 'success',
      app: { client_id: 'Iv1.test' },
      output: { summary: expect.stringContaining('<!-- suite:review-check v1 base="main" head=') as string },
    });
    // Review focus 5: #128's QA check is another App's.
    expect((await runs('3f2a1c0')).check_runs[0]).toMatchObject({ app: { client_id: 'Iv1.other' } });
    expect((await runs('d0d1d2d')).check_runs).toEqual([]);
  });

  it('lists the reviews of a pull request, paged', async () => {
    github = await startFakeGitHub({ maxPerPage: 1 });
    const reviews = await getJson(github, '/repos/acme/shop/pulls/131/reviews?per_page=100');
    expect(reviews.body).toEqual([
      expect.objectContaining({
        user: { login: 'ana', type: 'User' },
        author_association: 'COLLABORATOR',
        state: 'APPROVED',
        commit_id: sha('5c4d3e2'),
      }),
    ]);
  });

  it('searches review requests across every repository when no repo: is given', async () => {
    const fake = await start();
    const q = encodeURIComponent('is:pr is:open review-requested:@me archived:false');
    const found = (await getJson(fake, `/search/issues?q=${q}&per_page=20`)).body as unknown as {
      items: { number: number; repository_url: string }[];
    };
    expect(found.items.map((i) => [i.repository_url.replace(fake.url, ''), i.number])).toEqual([
      ['/repos/acme/shop', 128],
      ['/repos/acme/shop', 131],
      ['/repos/acme/docs', 12],
    ]);
  });

  it('keeps what is posted where the reads see it: check runs with the App that posted, statuses, reviews', async () => {
    const fake = await start();
    const app = await appToken(fake, 'Iv1.ok');
    const post = (path: string, body: object) =>
      fetch(`${fake.url}${path}`, { method: 'POST', headers: app, body: JSON.stringify(body) });
    const head = sha('3f2a1c0');
    expect(
      (
        await post('/repos/acme/shop/check-runs', {
          name: 'QA',
          head_sha: head,
          status: 'completed',
          conclusion: 'failure',
          output: { title: 'Base changed', summary: 'Test it again.' },
        })
      ).status,
    ).toBe(201);
    const runs = (await getJson(fake, `/repos/acme/shop/commits/${head}/check-runs?check_name=QA`, app))
      .body as unknown as { check_runs: Record<string, unknown>[] };
    expect(
      runs.check_runs.map((r) => [r['conclusion'], (r['app'] as { client_id: string }).client_id]),
    ).toEqual([
      ['failure', 'Iv1.ok'],
      ['success', 'Iv1.other'],
    ]);
    await post(`/repos/acme/shop/statuses/${head}`, {
      state: 'success',
      context: 'QA',
      description: '7 of 7 passed',
    });
    expect((await getJson(fake, `/repos/acme/shop/commits/${head}/statuses`)).body).toEqual([
      expect.objectContaining({ context: 'QA', state: 'success', creator: { login: 'ana' } }),
    ]);
    await post('/repos/acme/shop/pulls/128/reviews', { commit_id: head, event: 'APPROVE', body: 'Lovely.' });
    expect((await getJson(fake, '/repos/acme/shop/pulls/128/reviews')).body).toEqual([
      expect.objectContaining({ user: { login: 'ana', type: 'User' }, state: 'APPROVED', commit_id: head }),
    ]);
  });

  it('retargets a pull request to another base', async () => {
    const fake = await start();
    fake.retarget('shop', 128, 'release/1.x');
    expect((await getJson(fake, '/repos/acme/shop/pulls/128')).body).toMatchObject({
      base: { ref: 'release/1.x' },
    });
  });
});

import { afterEach, describe, expect, it } from 'vitest';

import { checkPath } from '#core/accounts/host-calls';
import { defaultClientId, hostEndpoints, isHostPage, useTestGitLab } from '#core/accounts/hosts';
import { harness, type Harness } from './helpers';

// Review Phase 3 plan §3.3.1 and §3.3.3 (PR 2): where a GitLab account lives (the account's host, the API under
// /api/v4, one rule on 443), the test hook that serves gitlab.com from the fake GitLab, GitLab's headers and errors, and
// the paths a GitLab request may take: an encoded project path, never a dot segment (review focus 4).

const https = (host: string) => ({ host, port: 443, protocol: 'https' });

describe('GitLab hosts', () => {
  afterEach(() => useTestGitLab(null));

  it('serves the sign-in and the API on the account’s host, under /api/v4, with one rule', () => {
    for (const host of ['gitlab.com', 'gitlab.acme.dev', 'acme.gitlab-dedicated.com'])
      expect(hostEndpoints(host, 'gitlab')).toEqual({
        web: `https://${host}`,
        api: `https://${host}/api/v4`,
        rules: [https(host)],
      });
    expect(isHostPage('gitlab.acme.dev', 'https://gitlab.acme.dev/oauth/device', 'gitlab')).toBe(true);
    expect(isHostPage('gitlab.acme.dev', 'https://evil.test/oauth/device', 'gitlab')).toBe(false);
  });

  it('serves gitlab.com from the fake GitLab only at a plain http loopback URL', () => {
    for (const url of ['https://127.0.0.1:4568', 'http://10.0.0.5:4568', 'http://gitlab.example:4568'])
      expect(() => useTestGitLab(url), url).toThrow();
    useTestGitLab('http://127.0.0.1:4568/');
    expect(hostEndpoints('gitlab.com', 'gitlab')).toEqual({
      web: 'http://127.0.0.1:4568',
      api: 'http://127.0.0.1:4568/api/v4',
      rules: [{ host: '127.0.0.1', port: 4568, protocol: 'https' }],
    });
    expect(defaultClientId('gitlab.com', 'gitlab')).toBe('gl.test');
    // Only gitlab.com, and only GitLab's: a self-managed host and GitHub stay where they are.
    expect(hostEndpoints('gitlab.acme.dev', 'gitlab').api).toBe('https://gitlab.acme.dev/api/v4');
    expect(hostEndpoints('github.com').api).toBe('https://api.github.com');
  });

  it('has no default client ID for a self-managed host, nor for gitlab.com until one is registered', () => {
    expect(defaultClientId('gitlab.acme.dev', 'gitlab')).toBe('');
    expect(defaultClientId('gitlab.com', 'gitlab')).toBe('');
  });
});

describe('GitLab API paths (review focus 4)', () => {
  it('takes an encoded project path in a subgroup, and an encoded file or branch name', () => {
    for (const path of [
      '/projects/web%2Fshop%2Fstorefront',
      '/projects/web%2Fshop%2Fstorefront/merge_requests/12/notes',
      '/projects/7/repository/files/.suite%2Fproject.json',
      '/projects/7/repository/branches/feature%2Fa%23b',
    ])
      expect(() => checkPath('gitlab', path), path).not.toThrow();
  });

  it('refuses a dot segment once %2F is decoded, an encoded dot or backslash, and a control byte', () => {
    for (const path of [
      '/projects/web%2F..%2Fadmin',
      '/projects/..%2Fusers',
      '/projects/a/../b',
      '/projects/%2E%2E/users',
      '/projects/a%2e%2e',
      '/projects/a%5Cb',
      '/projects/a%00b',
      '/projects/a%0Ab',
      '/projects/a?x=1',
    ])
      expect(() => checkPath('gitlab', path), path).toThrow();
  });

  it('keeps refusing any encoded slash on GitHub', () => {
    expect(() => checkPath('github', '/repos/acme%2Fweb/shop')).toThrow();
    expect(() => checkPath('github', '/repos/acme/shop/pulls')).not.toThrow();
  });
});

describe('GitLab requests', () => {
  let h: Harness;
  afterEach(async () => h.close());

  const projectPath = { method: 'GET', path: '/projects/acme%2Fweb%2Fstorefront', reason: 'api' } as const;

  it('sends GitLab’s headers, never GitHub’s, with the project path still encoded', async () => {
    h = await harness();
    const account = await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });

    const answer = await h.service.request(account.id, projectPath, AbortSignal.timeout(5_000));

    expect(answer.body).toMatchObject({ path_with_namespace: 'acme/web/storefront' });
    expect(h.gitlab.requests.at(-1)).toMatchObject({
      path: '/projects/acme%2Fweb%2Fstorefront',
      auth: 'pat',
      accept: 'application/json',
      githubHeaders: false,
    });
    expect(h.gitlab.requests.at(-1)?.userAgent).toMatch(/\S/);
    expect(answer.rateLimit.remaining).toBeGreaterThan(0);
  });

  it('records no rate limit from an answer without GitLab’s RateLimit headers', async () => {
    h = await harness();
    const account = await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
    h.gitlab.respondNext({ path: '/projects/acme%2Fweb%2Fstorefront' }, { status: 200, body: {} });
    const before = Date.now();

    const { rateLimit } = await h.service.request(account.id, projectPath, AbortSignal.timeout(5_000));

    // Nothing to wait for: the reset is now, so the watcher never skips the account for it.
    expect(rateLimit.remaining).toBe(0);
    expect(Date.parse(rateLimit.resetAt)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(rateLimit.resetAt)).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('reads GitLab’s message, a string or an object, and answers a 409 as a conflict', async () => {
    h = await harness();
    const account = await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
    const approve = {
      method: 'POST',
      path: '/projects/7/merge_requests/12/approve',
      body: { sha: 'b'.repeat(40) },
      reason: 'api',
    } as const;
    await expect(h.service.request(account.id, approve, AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      detail: 'SHA does not match HEAD of source branch',
      data: { reason: 'conflict' },
    });
    h.gitlab.respondNext(
      { path: '/projects/7/merge_requests/12/notes' },
      { status: 400, body: { message: { body: ['is too long', 'is missing'], note: ['is invalid'] } } },
    );
    await expect(
      h.service.request(
        account.id,
        { method: 'POST', path: '/projects/7/merge_requests/12/notes', body: { body: 'x' }, reason: 'api' },
        AbortSignal.timeout(5_000),
      ),
    ).rejects.toMatchObject({ detail: 'body is too long, is missing; note is invalid' });
  });

  it('refuses a path with a decoded dot segment before sending anything', async () => {
    h = await harness();
    const account = await h.service.addToken({ kind: 'gitlab', token: 'glpat-ana' });
    const sent = h.gitlab.requests.length;
    await expect(
      h.service.request(
        account.id,
        { method: 'GET', path: '/projects/acme%2F..%2Fadmin', reason: 'api' },
        AbortSignal.timeout(5_000),
      ),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(h.gitlab.requests).toHaveLength(sent);
  });
});

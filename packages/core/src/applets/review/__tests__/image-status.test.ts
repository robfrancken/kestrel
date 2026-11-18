import { describe, expect, it } from 'vitest';

import { imageOf, registryAllowed, type ImageStatus } from '../image-status';

// Review Phase 3 plan §3.5 (2.74.0; WP 14.19): the image CI recorded on the tested commit, as a `preview-image` commit
// status, offered only when it passes every check: the description parses as `<registry>/<path>@sha256:<hex>`, the
// registry is the code host's, and its creator is a writer or the CI's bot. Otherwise the answer says why.

const sha = 'a'.repeat(40);
const digest = `sha256:${'cd'.repeat(32)}`;
const status = (patch: Partial<ImageStatus> = {}): ImageStatus => ({
  context: 'preview-image',
  state: 'success',
  description: `ghcr.io/acme/shop@${digest}`,
  creator: 'github-actions[bot]',
  at: '2026-11-14T10:00:00Z',
  ...patch,
});
const writers =
  (...logins: string[]) =>
  (login: string) =>
    Promise.resolve(logins.includes(login));

describe('the registry a code host’s images come from', () => {
  it('is ghcr.io for github.com, registry.gitlab.com for gitlab.com, else the host or registry.<host>', () => {
    expect(registryAllowed('ghcr.io/acme/shop', 'github.com')).toBe(true);
    expect(registryAllowed('registry.gitlab.com/acme/shop', 'gitlab.com')).toBe(true);
    expect(registryAllowed('git.example.com:5050/acme/shop', 'git.example.com')).toBe(true);
    expect(registryAllowed('registry.git.example.com/acme/shop', 'git.example.com')).toBe(true);
    for (const [reference, host] of [
      ['docker.io/acme/shop', 'github.com'],
      ['ghcr.io.evil.com/acme/shop', 'github.com'],
      ['registry.gitlab.com/acme/shop', 'github.com'],
      ['evil.example.com/acme/shop', 'git.example.com'],
    ])
      expect(registryAllowed(reference!, host!), reference).toBe(false);
  });
});

describe('the image of the tested commit', () => {
  it('is the newest successful preview-image status, by digest, and names who built it', async () => {
    const answer = await imageOf(
      sha,
      [status(), status({ description: 'ghcr.io/acme/old@' + digest })],
      'github.com',
      writers(),
    );
    expect(answer).toEqual({
      sha,
      image: {
        reference: 'ghcr.io/acme/shop',
        digest,
        builtBy: 'github-actions[bot]',
        at: '2026-11-14T10:00:00Z',
      },
      problem: null,
    });
  });

  it('says why there is none', async () => {
    const cases: [ImageStatus[], string][] = [
      [[], 'notBuilt'],
      [[status({ state: 'pending' })], 'notBuilt'],
      [[status({ context: 'ci/build' })], 'notBuilt'],
      [[status({ description: 'ghcr.io/acme/shop:latest' })], 'unreadable'],
      [[status({ description: `ghcr.io/acme/shop@${digest} and more` })], 'unreadable'],
      [[status({ description: null })], 'unreadable'],
      [[status({ description: `docker.io/acme/shop@${digest}` })], 'registryNotAllowed'],
      [[status({ creator: 'mallory' })], 'builderNotTrusted'],
      [[status({ creator: null })], 'builderNotTrusted'],
    ];
    for (const [statuses, problem] of cases)
      expect(await imageOf(sha, statuses, 'github.com', writers('ana')), problem).toEqual({
        sha,
        image: null,
        problem,
      });
  });

  it('takes a writer as the builder too', async () => {
    expect(
      (await imageOf(sha, [status({ creator: 'ana' })], 'github.com', writers('ana'))).image?.builtBy,
    ).toBe('ana');
  });
});

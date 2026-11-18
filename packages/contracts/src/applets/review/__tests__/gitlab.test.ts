import { describe, expect, it } from 'vitest';

import {
  parsePullText,
  parseRepoText,
  REPO_NAMESPACE_MAX,
  RepoRefSchema,
  ReviewSectionSchema,
  reviewChecklists,
} from '../index';

// Review Phase 3 plan §3.3 and §6.2: GitLab names a project by its namespace, one or more groups deep, writes its
// merge requests as `/-/merge_requests/12` or `group/project!12`, and keeps no `/-/` in a clone URL. GitHub's forms
// still read as they did (methods.test.ts).

const storefront = { host: 'gitlab.com', owner: 'acme/web', name: 'storefront' };

describe('GitLab repositories (plan §6.2)', () => {
  it('takes an owner that is a namespace of up to 20 groups', () => {
    expect(RepoRefSchema.parse(storefront)).toEqual(storefront);
    const deep = Array.from({ length: 20 }, (_, n) => `g${n}`).join('/');
    expect(RepoRefSchema.safeParse({ ...storefront, owner: deep }).success).toBe(true);
    expect(RepoRefSchema.safeParse({ ...storefront, owner: `${deep}/g20` }).success).toBe(false);
    expect(
      RepoRefSchema.safeParse({
        ...storefront,
        owner: `${'a'.repeat(99)}/${'b'.repeat(99)}/${'c'.repeat(99)}`,
      }).success,
    ).toBe(false);
    expect(REPO_NAMESPACE_MAX).toBe(255);
  });

  it('refuses namespaces that could climb or hide a path', () => {
    for (const owner of [
      'acme/..',
      '../acme',
      'acme//web',
      '/acme',
      'acme/',
      'acme/.web',
      'acme\\web',
      'acme/w eb',
    ])
      expect(RepoRefSchema.safeParse({ ...storefront, owner }).success, owner).toBe(false);
  });

  it('reads project URLs, clone URLs, remotes and host/namespace/name', () => {
    expect(parseRepoText('https://gitlab.com/acme/web/storefront/-/merge_requests/12/diffs')).toEqual(
      storefront,
    );
    expect(parseRepoText('https://gitlab.com/acme/web/storefront/-/tree/main')).toEqual(storefront);
    expect(parseRepoText('https://gitlab.com/acme/web/storefront.git')).toEqual(storefront);
    expect(parseRepoText('git@gitlab.com:acme/web/storefront.git')).toEqual(storefront);
    expect(parseRepoText('ssh://git@gitlab.com:2222/acme/web/storefront.git')).toEqual(storefront);
    expect(parseRepoText('gitlab.com/acme/web/storefront')).toEqual(storefront);
    expect(parseRepoText('gitlab.acme.dev/acme/shop')).toEqual({
      host: 'gitlab.acme.dev',
      owner: 'acme',
      name: 'shop',
    });
  });

  it('refuses GitLab text that names no project', () => {
    for (const text of [
      'https://gitlab.com/acme/-/merge_requests/1',
      'https://gitlab.com/-/merge_requests/1',
      'git@gitlab.com:storefront.git',
      'gitlab.com/acme/../storefront',
      'acme/web/storefront',
    ])
      expect(parseRepoText(text), text).toBeNull();
  });

  it('reads merge requests by URL and by reference', () => {
    expect(parsePullText('https://gitlab.com/acme/web/storefront/-/merge_requests/12')).toEqual({
      repository: storefront,
      number: 12,
    });
    expect(parsePullText('https://gitlab.com/acme/web/storefront/-/merge_requests/12/diffs#note_3')).toEqual({
      repository: storefront,
      number: 12,
    });
    expect(parsePullText('gitlab.com/acme/web/storefront!12')).toEqual({
      repository: storefront,
      number: 12,
    });
    expect(parsePullText('acme/shop!12')).toEqual({
      repository: { host: 'github.com', owner: 'acme', name: 'shop' },
      number: 12,
    });
    expect(parsePullText('!12')).toBeNull();
    expect(parsePullText('https://gitlab.com/acme/web/storefront/-/issues/12')).toBeNull();
  });

  it('takes host/namespace/name as the project file repository', () => {
    expect(ReviewSectionSchema.safeParse({ repository: 'gitlab.com/acme/web/storefront' }).success).toBe(
      true,
    );
    expect(ReviewSectionSchema.safeParse({ repository: 'github.com/acme/shop' }).success).toBe(true);
    for (const repository of ['acme/shop', 'gitlab.com/acme', 'gitlab.com/acme/../shop'])
      expect(ReviewSectionSchema.safeParse({ repository }).success, repository).toBe(false);
  });
});

describe('roles on checklists and steps (plan §3.2.3)', () => {
  it('gives a step its own roles, else its checklist’s, else none', () => {
    const section = ReviewSectionSchema.parse({
      checklists: [
        {
          id: 'launch',
          name: 'Launch',
          roles: ['product'],
          steps: ['Pricing reads clearly', { title: 'Spacing matches the mock-up', roles: ['design', 'qa'] }],
        },
        { id: 'smoke', name: 'Smoke', steps: ['Signing in works'] },
      ],
    });
    const [launch, smoke] = reviewChecklists(section);
    expect(launch!.steps.map((s) => s.roles)).toEqual([['product'], ['design', 'qa']]);
    expect(smoke!.steps[0]!.roles).toEqual([]);
  });

  it('refuses unknown, repeated, empty or too many roles', () => {
    for (const roles of [['manager'], ['qa', 'qa'], [], ['qa', 'design', 'product', 'qa']])
      expect(
        ReviewSectionSchema.safeParse({ checklists: [{ id: 'a', name: 'A', roles, steps: ['x'] }] }).success,
        JSON.stringify(roles),
      ).toBe(false);
  });
});

describe('which host is GitLab (contract review of #342, item 2)', () => {
  it("reads a GitLab project's home URL whole, without /-/", () => {
    expect(parseRepoText('https://gitlab.com/acme/web/storefront')).toEqual(storefront);
    expect(parseRepoText('https://gitlab.com/acme/web/storefront/')).toEqual(storefront);
    const selfManaged = { ...storefront, host: 'gitlab.acme.dev' };
    const kindOf = (host: string) => (host === 'gitlab.acme.dev' ? 'gitlab' : 'github');
    expect(parseRepoText('https://gitlab.acme.dev/acme/web/storefront', undefined, kindOf)).toEqual(
      selfManaged,
    );
    expect(parseRepoText('gitlab.acme.dev/acme/web/storefront', undefined, kindOf)).toEqual(selfManaged);
  });

  it('gives a GitHub host exactly two segments', () => {
    for (const text of [
      'github.com/acme/shop/extra',
      'git@github.com:acme/shop/extra.git',
      'https://github.com/acme/shop/extra.git',
    ])
      expect(parseRepoText(text), text).toBeNull();
    expect(parseRepoText('https://github.com/acme/shop/tree/main')).toEqual({
      host: 'github.com',
      owner: 'acme',
      name: 'shop',
    });
  });
});

import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createStatement, dropStatement } from '#core/applets/sites/branches/database';
import {
  branchDatabaseName,
  branchUrl,
  repositoryOf,
  siteRootIn,
  worktreePath,
} from '#core/applets/sites/branches/names';

// Local sites design §9.1 and D5: where a branch's worktree goes, what its database and host are called.

describe('branch database names', () => {
  it('joins the main database and the branch slug with underscores', () => {
    expect(branchDatabaseName('shop', 'feature-x')).toBe('shop_feature_x');
  });

  it('keeps only lowercase letters, digits and underscores', () => {
    expect(branchDatabaseName('Shop-DB.v2', 'pr-7')).toBe('shop_db_v2_pr_7');
    expect(branchDatabaseName('`; DROP', 'x')).toBe('___drop_x');
  });

  it('cuts to 63 characters with a hash suffix, the same every time', () => {
    const name = branchDatabaseName('a'.repeat(50), 'feature-with-a-long-name');
    expect(name).toHaveLength(63);
    expect(name).toMatch(/^a{50}_featu_[0-9a-f]{6}$/);
    expect(branchDatabaseName('a'.repeat(50), 'feature-with-a-long-name')).toBe(name);
    expect(branchDatabaseName('a'.repeat(50), 'feature-with-another-name')).not.toBe(name);
  });

  it('names the database after the site when the main one has no name', () => {
    expect(branchDatabaseName('', 'pr-7')).toBe('site_pr_7');
  });
});

describe('worktree paths (D5)', () => {
  it('goes beside the repository, in <folder>.worktrees', () => {
    expect(worktreePath(path.join('/code', 'shop'), 'feature-x')).toBe(
      path.join('/code', 'shop.worktrees', 'feature-x'),
    );
  });

  it('goes into sites.worktreesFolder when it is set (WP 13.9b)', () => {
    expect(worktreePath(path.join('/code', 'shop'), 'feature-x', path.join('/trees'))).toBe(
      path.join('/trees', 'shop.worktrees', 'feature-x'),
    );
  });

  it('puts the branch site where the main site sits in the repository', () => {
    const worktree = path.join('/code', 'mono.worktrees', 'pr-7');
    expect(siteRootIn(worktree, path.join('/code', 'mono'), path.join('/code', 'mono'))).toBe(worktree);
    expect(siteRootIn(worktree, path.join('/code', 'mono'), path.join('/code', 'mono', 'apps', 'shop'))).toBe(
      path.join(worktree, 'apps', 'shop'),
    );
  });

  it('refuses a main site outside its repository', () => {
    expect(() => siteRootIn('/w', path.join('/code', 'mono'), path.join('/code', 'other'))).toThrow();
  });
});

describe('branch URLs (§7.2)', () => {
  it('names the branch under its main site on the router port', () => {
    expect(branchUrl('feature-x', 'shop', 8180)).toBe('http://feature-x.shop.localhost:8180');
  });

  it('leaves the port out on 80, as a browser does', () => {
    expect(branchUrl('feature-x', 'shop', 80)).toBe('http://feature-x.shop.localhost');
  });
});

describe('the repository of a worktree', () => {
  it('is the folder its .worktrees folder is named after', () => {
    expect(repositoryOf(worktreePath(path.join('/code', 'shop'), 'pr-7'))).toBe(path.join('/code', 'shop'));
  });
});

describe('branch database statements', () => {
  it('quotes the name for its dialect, and refuses a name branchDatabaseName wouldn’t make', () => {
    expect(createStatement('mysql', 'shop_pr_7')).toBe('CREATE DATABASE `shop_pr_7`');
    expect(dropStatement('postgres', 'shop_pr_7')).toBe('DROP DATABASE "shop_pr_7"');
    expect(() => dropStatement('mysql', 'shop`; DROP DATABASE main; --')).toThrow();
    expect(() => createStatement('postgres', 'Shop')).toThrow();
  });
});

// 2.73.0 (review Phase 3 plan §3.5): an image site's host goes under its main site, as a branch's does.
describe('an image site’s host', () => {
  it('is pr-<n>-image under its main site', async () => {
    const { createMemoryStore } = await import('#core/store/memory');
    const { siteHost } = await import('#core/applets/sites/branches/names');
    const store = createMemoryStore();
    const site = (name: string, extra: object = {}) =>
      store.sites.insert({
        name,
        slug: name,
        rootPath: '/projects/shop',
        projectId: null,
        environmentKey: null,
        phpSetting: '',
        processes: {},
        branch: null,
        ...extra,
      });
    const main = site('shop');
    const image = site('pr-42-image-shop', {
      image: {
        reference: 'ghcr.io/acme/shop',
        digest: `sha256:${'ab'.repeat(32)}`,
        pulledAt: null,
        pullRequest: 42,
        slug: 'pr-42-image',
        mainSiteId: main.id,
        container: 'x',
        hostPort: 0,
      },
    });
    expect(siteHost(image, store)).toBe('pr-42-image.shop.localhost');
    expect(siteHost(main, store)).toBe('shop.localhost');
  });
});

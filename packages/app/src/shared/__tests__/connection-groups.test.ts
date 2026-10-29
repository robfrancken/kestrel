import { createMockCoreClient } from '@suite/mock-core/testing';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import { effectScope } from 'vue';

import { groupConnections, useConnectionGroups } from '../composables/connection-groups';

// The connections Settings → Agents and Settings → AI list (WP 5.18 plan §3.8 item 3, WP 5.16 plan §3.8 item 3):
// grouped by Project, then No Project, each protected as the core decides it and with the access the caller lists.

interface Access {
  connectionId: string;
  on: boolean;
}

const connection = (id: string, name: string, environment: 'local' | 'staging' | 'production') => ({
  id,
  name,
  environment,
  preConnect: null,
});

describe('groupConnections', () => {
  const shop = { id: 'p-shop', name: 'shop', environments: [] };
  const blog = { id: 'p-blog', name: 'blog', environments: [] };

  it('groups by Project in the given order, then No Project, names sorted, each with its access', () => {
    const groups = groupConnections<Access>({
      connections: [
        connection('c-b', 'b-local', 'local'),
        connection('c-a', 'a-local', 'local'),
        connection('c-x', 'x-alone', 'local'),
        connection('c-blog', 'blog-db', 'local'),
      ],
      projects: [shop, blog],
      links: [
        { projectId: 'p-shop', environmentTag: 'local', protected: false, connectionId: 'c-b' },
        { projectId: 'p-shop', environmentTag: 'local', protected: false, connectionId: 'c-a' },
        { projectId: 'p-blog', environmentTag: 'local', protected: false, connectionId: 'c-blog' },
      ],
      protectedTags: new Set(),
      access: [{ connectionId: 'c-a', on: true }],
    });
    expect(groups.map((g) => [g.project?.name ?? null, g.rows.map((r) => r.name)])).toEqual([
      ['shop', ['a-local', 'b-local']],
      ['blog', ['blog-db']],
      [null, ['x-alone']],
    ]);
    expect(groups[0]?.rows.map((r) => r.access?.on ?? false)).toEqual([true, false]);
  });

  it('protects a connection by its own tag or by any environment it is linked to', () => {
    const groups = groupConnections<Access>({
      connections: [
        connection('c-prod', 'prod', 'production'),
        connection('c-linked', 'linked', 'local'),
        connection('c-free', 'free', 'local'),
      ],
      projects: [shop, blog],
      links: [
        { projectId: 'p-shop', environmentTag: 'local', protected: false, connectionId: 'c-linked' },
        { projectId: 'p-blog', environmentTag: 'staging', protected: false, connectionId: 'c-linked' },
      ],
      protectedTags: new Set(),
      access: [],
    });
    expect(groups.flatMap((g) => g.rows.map((r) => [r.name, r.protected]))).toEqual([
      ['linked', true],
      ['free', false],
      ['prod', true],
    ]);
    // A connection linked to two Projects is listed once, under the first.
    expect(groups.map((g) => g.project?.id ?? null)).toEqual(['p-shop', null]);
  });

  it('protects as the core does: by tag even with production lowered, by its policy, and by a linked policy', () => {
    const groups = groupConnections<Access>({
      connections: [
        // Production's execute rung lowered to allow: still protected by its tag (review of #430).
        connection('c-lowered', 'lowered', 'production'),
        // Its own tag's effective policy is protected.
        connection('c-policy', 'policy', 'local'),
        // A linked environment whose effective policy is protected (a team floor, say).
        connection('c-floor', 'floor', 'local'),
        connection('c-staged', 'staged', 'staging'),
      ],
      projects: [shop],
      links: [{ projectId: 'p-shop', environmentTag: 'testing', protected: true, connectionId: 'c-floor' }],
      protectedTags: new Set(['local'] as const),
      access: [],
    }).flatMap((g) => g.rows);
    const byName = Object.fromEntries(groups.map((r) => [r.name, r.protected]));
    expect(byName).toEqual({ lowered: true, policy: true, floor: true, staged: true });

    const plain = groupConnections<Access>({
      connections: [connection('c-free', 'free', 'local')],
      projects: [shop],
      links: [{ projectId: 'p-shop', environmentTag: 'testing', protected: false, connectionId: 'c-free' }],
      protectedTags: new Set(['development'] as const),
      access: [],
    });
    expect(plain[0]?.rows[0]?.protected).toBe(false);
  });

  it('notes a pre-connect command', () => {
    const groups = groupConnections<Access>({
      connections: [
        {
          ...connection('c-cmd', 'cmd', 'local'),
          preConnect: { command: 'op', args: [], env: {}, cwd: null, output: 'password', timeoutSeconds: 30 },
        },
      ],
      projects: [],
      links: [],
      protectedTags: new Set(),
      access: [],
    });
    expect(groups[0]?.rows[0]?.preConnect).toBe(true);
  });
});

describe('useConnectionGroups', () => {
  it('loads the connections with the access the caller lists, and records what the core saved', async () => {
    setActivePinia(createPinia());
    const core = createMockCoreClient({ scenario: 'projects' });
    const scope = effectScope();
    const listed: Access[] = [{ connectionId: 'c-unknown', on: true }];
    const groups = scope.run(() =>
      useConnectionGroups<Access>(
        core,
        () => Promise.resolve(listed),
        () => undefined,
      ),
    )!;
    await groups.load();
    const rows = groups.groups.value.flatMap((g) => g.rows);
    const prod = rows.find((r) => r.name === 'prod-eu');
    expect(prod?.protected).toBe(true);
    expect(groups.groups.value.map((g) => g.project?.name ?? null)).toContain('shop');

    groups.setAccess(prod!.id, { connectionId: prod!.id, on: true });
    expect(groups.groups.value.flatMap((g) => g.rows).find((r) => r.id === prod!.id)?.access).toEqual({
      connectionId: prod!.id,
      on: true,
    });
    groups.setAccess(prod!.id, null);
    expect(groups.groups.value.flatMap((g) => g.rows).find((r) => r.id === prod!.id)?.access).toBeNull();
    scope.stop();
  });
});

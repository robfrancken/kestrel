import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ProjectFile } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { projectFilePath } from '#core/projects/file';
import { createMemoryStore } from '#core/store/memory';
import { expectedPorts, privateRules, siteChecks, writeMonitorIgnores } from '../projects';

// Monitor applet design §4.6 step 2 and §4.8 (WPs 16.10, 16.13): the project file's `monitor` key, from every Project
// linked to a Server: its private packages and the ports it expects to be public. Projects whose folders are gone are
// read from their last valid file.

function linked(monitor: unknown) {
  const store = createMemoryStore();
  const add = (name: string, section: unknown) => {
    const project = store.projects.insert({
      rootPath: `/no/such/folder/${name}`,
      data: {
        name,
        color: null,
        environments: [],
        detected: {
          laravel: true,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: (section === undefined ? {} : { monitor: section }) as unknown as ProjectFile,
      },
    });
    store.projectLinks.add({
      projectId: project.id,
      environmentKey: 'production',
      applet: 'shared',
      kind: 'server',
      targetId: 'srv',
    });
  };
  add('shop', monitor);
  add('blog', { expectedPorts: [8080, 9000], privatePackages: ['@blog/*'] });
  add('plain', undefined);
  return store;
}

describe('the monitor key of a Server’s Projects', () => {
  it('merges every linked Project’s private packages and expected ports', async () => {
    const store = linked({ expectedPorts: [9000, 3306], privatePackages: ['acme/*'] });
    expect(await privateRules(store, { serverId: 'srv' })).toEqual({
      patterns: ['acme/*', '@blog/*'],
      unknown: false,
    });
    expect((await expectedPorts(store, 'srv')).sort((a, b) => a - b)).toEqual([3306, 8080, 9000]);
    expect(await expectedPorts(store, 'another')).toEqual([]);
  });

  it('gives each linked Project’s site checks with its Project, and none from a key that fails its schema', async () => {
    const store = linked({ checks: [{ site: 'shop.example.com', path: '/health', expect: 204 }] });
    const shop = store.projects.list().find((project) => project.data.name === 'shop')!.id;
    expect(await siteChecks(store, 'srv')).toEqual([
      { projectId: shop, site: 'shop.example.com', path: '/health', expect: 204 },
    ]);
    expect(
      await siteChecks(linked({ checks: [{ site: 'shop.example.com', path: '/../x' }] }), 'srv'),
    ).toEqual([]);
  });

  it('makes every package private and expects no port from a key that fails its schema', async () => {
    const store = linked({ expectedPorts: [70_000] });
    expect(await privateRules(store, { serverId: 'srv' })).toEqual({ patterns: ['@blog/*'], unknown: true });
    expect(await expectedPorts(store, 'srv')).toEqual([8080, 9000]);
  });
});

describe('a team ignore written to the project file', () => {
  const IGNORE = { id: 'CVE-2026-1234', reason: 'Not reachable' };

  function project(monitor: unknown) {
    const root = mkdtempSync(path.join(tmpdir(), 'suite-monitor-ignores-'));
    const file = projectFilePath(root);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, name: 'shop', environments: [], monitor }));
    const store = createMemoryStore();
    const { id } = store.projects.insert({
      rootPath: root,
      data: {
        name: 'shop',
        color: null,
        environments: [],
        detected: {
          laravel: true,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: null,
      },
    });
    const written = () => (JSON.parse(readFileSync(file, 'utf8')) as { monitor: unknown }).monitor;
    return { store, id, written, done: () => rmSync(root, { recursive: true, force: true }) };
  }

  it('changes only the ignores, keeping the private packages, the expected ports and keys it doesn’t know', async () => {
    const { store, id, written, done } = project({
      privatePackages: ['acme/*'],
      expectedPorts: [9000],
      futureKey: { kept: true },
    });
    try {
      await writeMonitorIgnores(store, id, (ignore) => [...ignore, IGNORE]);
      expect(written()).toEqual({
        privatePackages: ['acme/*'],
        expectedPorts: [9000],
        futureKey: { kept: true },
        ignore: [IGNORE],
      });
    } finally {
      done();
    }
  });

  it('refuses a monitor key that fails its schema, and leaves it as it was', async () => {
    const invalid = { privatePackages: ['acme/*'], expectedPorts: [70_000] };
    const { store, id, written, done } = project(invalid);
    try {
      await expect(writeMonitorIgnores(store, id, (ignore) => [...ignore, IGNORE])).rejects.toMatchObject({
        code: 'PROJECT_FILE_INVALID',
      });
      expect(written()).toEqual(invalid);
    } finally {
      done();
    }
  });
});

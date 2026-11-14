import type { ProjectFile } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createMemoryStore } from '#core/store/memory';
import { expectedPorts, privateRules } from '../projects';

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

  it('makes every package private and expects no port from a key that fails its schema', async () => {
    const store = linked({ expectedPorts: [70_000] });
    expect(await privateRules(store, { serverId: 'srv' })).toEqual({ patterns: ['@blog/*'], unknown: true });
    expect(await expectedPorts(store, 'srv')).toEqual([8080, 9000]);
  });
});

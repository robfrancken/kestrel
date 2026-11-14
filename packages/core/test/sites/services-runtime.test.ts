import { describe, expect, it } from 'vitest';

import { containerBinary, containerTool, supportsOverride } from '#core/containers/runtime';
import type { ToolFileSystem } from '#core/util/which';
import { fakeDocker, readyDocker } from './fakes/docker';

// Local sites design §8 and plan §3.4 (review focus 5): the container runtime is the user's own docker or podman, found
// on PATH or where its installers put it. A runtime that isn't there, whose engine doesn't answer, or that has no
// Compose is a named state, never an error.

const DOCKER = '/usr/local/bin/docker';
const PODMAN = '/opt/homebrew/bin/podman';
const locate = (found: Partial<Record<'docker' | 'podman', string>>) => (tool: 'docker' | 'podman') =>
  found[tool] ?? null;

describe('containerTool', () => {
  it('finds docker first, asks Compose for its version, then whether the engine answers', async () => {
    const docker = fakeDocker(readyDocker());
    expect(await containerTool('auto', locate({ docker: DOCKER, podman: PODMAN }), docker.run)).toEqual({
      tool: 'docker',
      state: 'ready',
      version: '2.29.7',
      binary: DOCKER,
    });
    expect(docker.calls.map(({ file, args, options }) => [file, args, options.timeoutMs])).toEqual([
      [DOCKER, ['compose', 'version', '--short'], 5000],
      [DOCKER, ['info', '--format', '{{.ServerVersion}}'], 10_000],
    ]);
  });

  it('says daemonDown when docker is installed but its engine does not answer', async () => {
    const docker = fakeDocker({
      ...readyDocker(),
      info: { code: 1, stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.' },
    });
    expect(await containerTool('auto', locate({ docker: DOCKER }), docker.run)).toEqual({
      tool: 'docker',
      state: 'daemonDown',
      version: '2.29.7',
      binary: DOCKER,
    });
  });

  it('uses podman when it is the only tool, and asks it in its own format', async () => {
    const podman = fakeDocker(readyDocker('v2.30.3'));
    expect(await containerTool('auto', locate({ podman: PODMAN }), podman.run)).toEqual({
      tool: 'podman',
      state: 'ready',
      version: '2.30.3',
      binary: PODMAN,
    });
    expect(podman.calls[1]?.args).toEqual(['info', '--format', '{{.Version.Version}}']);
  });

  it('takes only the tool the setting names', async () => {
    const podman = fakeDocker(readyDocker());
    const found = await containerTool('podman', locate({ docker: DOCKER, podman: PODMAN }), podman.run);
    expect(found).toMatchObject({ tool: 'podman', binary: PODMAN });
    expect(await containerTool('docker', locate({ podman: PODMAN }), podman.run)).toMatchObject({
      state: 'notInstalled',
    });
  });

  it('says notInstalled, running nothing, when neither docker nor podman is found', async () => {
    const none = fakeDocker();
    expect(await containerTool('auto', locate({}), none.run)).toEqual({
      tool: null,
      state: 'notInstalled',
      version: null,
      binary: null,
    });
    expect(none.calls).toEqual([]);
  });

  it('says noCompose when the compose plugin fails, without asking the engine', async () => {
    const docker = fakeDocker({
      'compose version': { code: 1, stderr: "docker: 'compose' is not a docker command." },
    });
    expect(await containerTool('auto', locate({ docker: DOCKER }), docker.run)).toEqual({
      tool: 'docker',
      state: 'noCompose',
      version: null,
      binary: DOCKER,
    });
    expect(docker.commands()).toEqual(['compose version --short']);
  });
});

describe('supportsOverride', () => {
  it('takes Compose 2.24.4 and later, which know the !override tag', () => {
    for (const version of ['2.24.4', '2.29.7', 'v2.30.1', '5.6.0'])
      expect(supportsOverride(version)).toBe(true);
    for (const version of ['2.20.2', '2.24.3', '1.29.2', 'podman-compose', null])
      expect(supportsOverride(version)).toBe(false);
  });
});

describe('containerBinary', () => {
  const fs = (files: string[]): ToolFileSystem => ({
    isFile: (file) => files.includes(file),
    list: () => [],
  });

  it('looks on PATH first, then where Docker Desktop, Homebrew, OrbStack and Rancher Desktop put it', () => {
    const search = { pathEnv: '/usr/bin:/bin', platform: 'darwin' as const, home: '/Users/dev' };
    expect(
      containerBinary('docker', { ...search, fs: fs(['/usr/bin/docker', '/usr/local/bin/docker']) }),
    ).toBe('/usr/bin/docker');
    expect(containerBinary('docker', { ...search, fs: fs(['/Users/dev/.orbstack/bin/docker']) })).toBe(
      '/Users/dev/.orbstack/bin/docker',
    );
    expect(containerBinary('docker', { ...search, fs: fs(['/Users/dev/.rd/bin/docker']) })).toBe(
      '/Users/dev/.rd/bin/docker',
    );
    expect(containerBinary('podman', { ...search, fs: fs(['/opt/homebrew/bin/podman']) })).toBe(
      '/opt/homebrew/bin/podman',
    );
    expect(containerBinary('docker', { ...search, fs: fs([]) })).toBeNull();
  });

  it('looks in Docker Desktop’s folder on Windows', () => {
    const file = 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe';
    expect(
      containerBinary('docker', {
        pathEnv: 'C:\\Windows\\System32',
        platform: 'win32',
        home: 'C:\\Users\\dev',
        programFiles: 'C:\\Program Files',
        fs: fs([file]),
      }),
    ).toBe(file);
  });
});

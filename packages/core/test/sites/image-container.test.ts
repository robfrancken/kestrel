import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import {
  containerName,
  inspectArgs,
  pullArgs,
  removeArgs,
  runArgs,
} from '#core/applets/sites/images/container';

// Image sites (2.73.0; review Phase 3 plan §3.5): the container runtime's argv, built from checked values, never a
// shell. Pulled by digest only; published on 127.0.0.1 only; the bridge network, never the host's; no mount, no
// privilege gain, no restart; only the plan's env; removed with its volumes.

const exe = brand.executableName;
const image = { reference: 'ghcr.io/acme/shop', digest: `sha256:${'ab'.repeat(32)}` };
const run = {
  ...image,
  name: containerName('site_1'),
  siteId: 'site_1',
  hostPort: 41_234,
  containerPort: 8080,
  env: [
    { key: 'APP_ENV', value: 'preview' },
    { key: 'FEATURE', value: 'a b; rm -rf /' },
  ],
};

describe('the image container’s argv', () => {
  it('pulls by digest only', () => {
    expect(pullArgs(image)).toEqual(['pull', `ghcr.io/acme/shop@sha256:${'ab'.repeat(32)}`]);
    expect(() => pullArgs({ ...image, digest: 'latest' })).toThrow();
    expect(() => pullArgs({ ...image, reference: 'ghcr.io/acme/shop:latest' })).toThrow();
    expect(() => pullArgs({ ...image, reference: '--privileged' })).toThrow();
  });

  it('runs it detached, on 127.0.0.1 only, on the bridge network, with only the plan’s env and no mount', () => {
    const args = runArgs(run);
    expect(args.slice(0, 2)).toEqual(['run', '--detach']);
    expect(args).toContain(`127.0.0.1:41234:8080`);
    expect(args[args.indexOf('--publish') + 1]).toBe('127.0.0.1:41234:8080');
    expect(args[args.indexOf('--network') + 1]).toBe('bridge');
    expect(args[args.indexOf('--restart') + 1]).toBe('no');
    expect(args[args.indexOf('--security-opt') + 1]).toBe('no-new-privileges');
    expect(args[args.indexOf('--pull') + 1]).toBe('never');
    expect(args[args.indexOf('--name') + 1]).toBe(`${exe}-image-site_1`);
    expect(args[args.indexOf('--label') + 1]).toBe(`${exe}.site=site_1`);
    // Each value is one argv entry: nothing reads it as a shell.
    expect(args).toContain('FEATURE=a b; rm -rf /');
    expect(args.filter((arg) => arg === '--env')).toHaveLength(2);
    for (const forbidden of ['--volume', '-v', '--mount', '--privileged', '--env-file', 'host'])
      expect(args, forbidden).not.toContain(forbidden);
    expect(args.at(-1)).toBe(`ghcr.io/acme/shop@sha256:${'ab'.repeat(32)}`);
  });

  it('refuses a value it can’t pass as it is', () => {
    expect(() => runArgs({ ...run, hostPort: 0 })).toThrow();
    expect(() => runArgs({ ...run, containerPort: 70_000 })).toThrow();
    expect(() => runArgs({ ...run, env: [{ key: 'bad key', value: 'x' }] })).toThrow();
    expect(() => runArgs({ ...run, env: [{ key: 'A', value: 'two\nlines' }] })).toThrow();
    expect(() => containerName('../x')).toThrow();
  });

  it('removes the container and its volumes', () => {
    expect(removeArgs(run.name)).toEqual(['rm', '--force', '--volumes', `${exe}-image-site_1`]);
    expect(() => removeArgs('-rf')).toThrow();
  });
});

describe('the container’s state', () => {
  it('is read by its checked name, and only whether it runs', () => {
    expect(inspectArgs(run.name)).toEqual([
      'inspect',
      '--format',
      '{{.State.Running}}',
      `${exe}-image-site_1`,
    ]);
    expect(() => inspectArgs('--all')).toThrow();
  });
});

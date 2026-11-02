import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { driverEnvironment } from '#core/external-drivers/env';

// WP 5.1 approval change 1: the core's own cloud keys and agent socket never reach a driver's process. A real child
// spawned with the driver's environment reports what it was given.

describe('a driver process', () => {
  it('gets no AWS_SECRET_ACCESS_KEY, SSH_AUTH_SOCK, token or API key from the core', () => {
    const env = driverEnvironment({
      ...process.env,
      AWS_SECRET_ACCESS_KEY: 'canary-aws-secret',
      SSH_AUTH_SOCK: '/tmp/canary-agent.sock',
      GITHUB_TOKEN: 'canary-token',
      ANTHROPIC_API_KEY: 'canary-key',
    });
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], {
      env,
      encoding: 'utf8',
      shell: false,
    });
    expect(child.status).toBe(0);
    const seen = JSON.parse(child.stdout) as Record<string, string>;
    for (const name of ['AWS_SECRET_ACCESS_KEY', 'SSH_AUTH_SOCK', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY'])
      expect(seen, name).not.toHaveProperty(name);
    expect(child.stdout).not.toContain('canary');
  });
});

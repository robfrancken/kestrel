import { spawnSync } from 'node:child_process';

import { describe, expect, it, vi } from 'vitest';

import { driverEnvironment } from '#core/external-drivers/env';
import { createSecretSet } from '#core/external-drivers/secrets';
import { connect, hostedFake, run, until } from './harness';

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

describe('the secrets a driver was given', () => {
  it('says whether a text holds one, as redaction finds it', () => {
    const secrets = createSecretSet();
    expect(secrets.holds('anything')).toBe(false);
    const release = secrets.add(['canary-pw', 'abc', null, '']);
    expect(secrets.holds("SELECT 'canary-pw'")).toBe(true);
    // Values too short to redact are too short to refuse: "abc" would be in half the SQL anyone writes.
    expect(secrets.holds('SELECT abc FROM t')).toBe(false);
    expect(secrets.holds('SELECT 1')).toBe(false);
    release();
  });
});

// WP 5.1 PR 6 (plan §3.7, approval change 5): a real driver process that echoes the password everywhere it can. The
// password is in no log line, error, server version or result command the host passes on; it is never in the
// driver's argv; and the core's own secrets never reach the driver's environment.
describe.runIf(process.platform !== 'win32')('a driver process that echoes the password', () => {
  const CANARY = 'canary-pw-7f3a9';

  it('reaches no log line, error, server info or result command', async () => {
    const hosted = await hostedFake({ args: ['--echo-password'] });
    const session = await connect(hosted, { password: CANARY });
    const seen: unknown[] = [session.server];
    seen.push(
      await session.execute('SELECT 1', {
        signal: new AbortController().signal,
        batchSize: 10,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      }),
    );
    seen.push(await run(session, 'SELECT * FROM no_such_table').catch((error: unknown) => error));
    await session.close();
    await hosted.host.stop();
    expect(JSON.stringify(seen)).not.toContain(CANARY);
    expect(JSON.stringify(seen)).toContain('[redacted]');
    expect(hosted.logger.lines.some((line) => JSON.stringify(line).includes('connecting with'))).toBe(true);
    expect(JSON.stringify(hosted.logger.lines)).not.toContain(CANARY);
  });

  it('is never in the driver’s argv', async () => {
    const hosted = await hostedFake();
    await connect(hosted, { password: CANARY });
    const pid = hosted.host.pid();
    const args = spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout;
    expect(args).toContain('driver');
    expect(args).not.toContain(CANARY);
  });

  it('gets none of the core’s own secrets in its environment', async () => {
    vi.stubEnv('PGPASSWORD', 'canary-pg');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'canary-aws');
    vi.stubEnv('SSH_AUTH_SOCK', '/tmp/canary.sock');
    try {
      const hosted = await hostedFake({ args: ['--report-env'] });
      await connect(hosted);
      await until(() => hosted.logger.lines.some((line) => JSON.stringify(line).includes('env: ')));
      const reported = JSON.stringify(
        hosted.logger.lines.find((line) => JSON.stringify(line).includes('env: ')),
      );
      for (const name of ['PGPASSWORD', 'AWS_SECRET_ACCESS_KEY', 'SSH_AUTH_SOCK'])
        expect(reported).not.toContain(name);
      expect(reported).toContain('PATH');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

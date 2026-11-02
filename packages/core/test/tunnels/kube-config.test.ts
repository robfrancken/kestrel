import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { KubeContextSchema } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { kubeContexts, kubeNamespaces, kubeTargets, maskExecArgs } from '#core/tunnels/kube-config';
import { kubeServer } from '#core/tunnels/kubernetes';

// WP 5.19 §3.3: the Kubernetes pickers, through the kubectl fake. A kubeconfig's secrets never reach the result: the
// core reads only names, the cluster's server URL and an `exec` user's command, with secret-named flags masked.

const posix = process.platform !== 'win32';
const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const KUBECTL = {
  tool: 'kubectl' as const,
  program: path.join(FIXTURES, 'bin', 'kubectl'),
  prefixArgs: [],
  configured: false,
};

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-kube-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const deps = (env: Record<string, string> = {}) => ({
  signal: new AbortController().signal,
  env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: temp, ...env },
  home: temp,
});

describe('maskExecArgs', () => {
  it('masks the value after a secret-named flag, in both forms, and keeps the rest', () => {
    expect(
      maskExecArgs([
        'get-token',
        '--client-id',
        'dev',
        '--client-secret',
        's3cret',
        '--token=t0ken',
        '--region',
        'eu',
      ]),
    ).toEqual([
      'get-token',
      '--client-id',
      'dev',
      '--client-secret',
      '••••',
      '--token=••••',
      '--region',
      'eu',
    ]);
  });
});

describe.skipIf(!posix)('kubeContexts', () => {
  it('lists each context with its cluster, namespace, current flag and exec sign-in, never a secret or exec.env', async () => {
    const { contexts } = await kubeContexts(KUBECTL, { kubeconfig: null }, deps());
    expect(contexts.map((c) => [c.name, c.current])).toEqual([
      ['staging', true],
      ['arn:aws:eks:eu-west-1:123456789012:cluster/prod', false],
      ['oidc-dev', false],
    ]);
    expect(contexts[0]).toMatchObject({ cluster: 'staging', namespace: 'data', signIn: null });
    expect(contexts[1]?.signIn).toEqual({
      command: 'aws',
      args: ['--region', 'eu-west-1', 'eks', 'get-token', '--cluster-name', 'prod', '--output', 'json'],
    });
    expect(contexts[2]?.signIn?.command).toBe('/usr/local/bin/kubelogin');
    const text = JSON.stringify(contexts);
    for (const secret of [
      'REDACTED',
      'DATA+OMITTED',
      'kube-exec-secret-canary',
      'kube-exec-token-canary',
      'prod-sso',
    ])
      expect(text, secret).not.toContain(secret);
  });

  it('fails TOOL_FAILED badOutput past 4 MiB of output', async () => {
    const fixture = JSON.parse(readFileSync(path.join(FIXTURES, 'kube.json'), 'utf8')) as {
      config: { preferences?: unknown };
    };
    fixture.config.preferences = { padding: 'x'.repeat(4 * 1024 * 1024 + 1) };
    const big = path.join(temp, 'big.json');
    writeFileSync(big, JSON.stringify(fixture));
    await expect(
      kubeContexts(KUBECTL, { kubeconfig: null }, deps({ FAKE_CLOUD_KUBE_FIXTURE: big })),
    ).rejects.toMatchObject({ code: 'TOOL_FAILED', data: { reason: 'badOutput' } });
  });
});

/** A JSON kubeconfig in the temp folder with one context per `exec` user, and one cluster at `server`. */
function ownConfig(
  execs: { command: string; args?: string[] }[],
  server = 'https://own.example.com',
): string {
  const file = path.join(temp, 'own.json');
  writeFileSync(
    file,
    JSON.stringify({
      'current-context': 'c0',
      clusters: [{ name: 'own', cluster: { server } }],
      contexts: execs.map((_, i) => ({ name: `c${i}`, context: { cluster: 'own', user: `u${i}` } })),
      users: execs.map((exec, i) => ({ name: `u${i}`, user: { exec } })),
    }),
  );
  return file;
}

describe.skipIf(!posix)('kubeContexts: an exec user as written (review of #503, M2 and L6)', () => {
  it('shows the command as the kubeconfig writes it, a relative or home path included, with secret shapes masked', async () => {
    const kubeconfig = ownConfig([
      { command: './aws' },
      { command: '~/Downloads/aws' },
      { command: 'C:\\Tools\\kubelogin.exe' },
      { command: 'https://me:hunter22@example.com/plugin' },
    ]);
    const { contexts } = await kubeContexts(KUBECTL, { kubeconfig }, deps());
    expect(contexts.map((c) => c.signIn?.command)).toEqual([
      './aws',
      '~/Downloads/aws',
      'C:\\Tools\\kubelogin.exe',
      expect.not.stringContaining('hunter22'),
    ]);
  });

  it('keeps the first 40 arguments, cuts a long one and a long command, and never fails the whole list', async () => {
    const kubeconfig = ownConfig([
      { command: 'aws', args: Array.from({ length: 60 }, (_, i) => `a${i}`) },
      { command: 'x'.repeat(5000), args: ['y'.repeat(2000)] },
    ]);
    const { contexts } = await kubeContexts(KUBECTL, { kubeconfig }, deps());
    expect(contexts[0]?.signIn?.args).toHaveLength(40);
    expect(contexts[0]?.signIn?.args[39]).toBe('a39');
    expect(contexts[1]?.signIn?.command.length).toBeLessThanOrEqual(4096);
    expect(contexts[1]?.signIn?.command.startsWith('xxx')).toBe(true);
    expect(contexts[1]?.signIn?.args[0]?.length).toBeLessThanOrEqual(1024);
    expect(KubeContextSchema.array().safeParse(contexts).success).toBe(true);
  });
});

describe.skipIf(!posix)('kubeNamespaces', () => {
  it('lists the namespaces, and answers listable: false when RBAC forbids listing them', async () => {
    const listed = await kubeNamespaces(KUBECTL, { kubeconfig: null, context: 'staging' }, deps());
    expect(listed.listable).toBe(true);
    expect(listed.namespaces).toEqual(expect.arrayContaining(['data', 'default']));
    expect(
      await kubeNamespaces(
        KUBECTL,
        { kubeconfig: null, context: 'staging' },
        deps({ FAKE_CLOUD_FAIL: 'denied' }),
      ),
    ).toEqual({ namespaces: [], listable: false });
  });

  it('refuses a context that reads as an option before anything runs', async () => {
    const log = path.join(temp, 'runs.jsonl');
    await expect(
      kubeNamespaces(
        KUBECTL,
        { kubeconfig: null, context: '--kubeconfig=/x' },
        deps({ FAKE_CLOUD_LOG: log }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'cloudField' } });
    expect(() => readFileSync(log)).toThrow();
  });
});

describe.skipIf(!posix)('kubeTargets', () => {
  it('lists services with their ports and only running pods, asking for running pods', async () => {
    const log = path.join(temp, 'runs.jsonl');
    const { targets } = await kubeTargets(
      KUBECTL,
      { kubeconfig: null, context: 'staging', namespace: 'data' },
      deps({ FAKE_CLOUD_LOG: log }),
    );
    expect(targets.find((t) => t.kind === 'service' && t.name === 'postgres')?.ports[0]).toMatchObject({
      port: 5432,
    });
    expect(targets.find((t) => t.name === 'postgres-0')?.ports.map((p) => p.port)).toEqual([5432, 9187]);
    expect(targets.filter((t) => t.kind === 'pod').length).toBeGreaterThan(0);
    const runs = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { argv: string[] });
    expect(runs.some((run) => run.argv.includes('--field-selector=status.phase=Running'))).toBe(true);
    for (const run of runs) expect(run.argv).toContain('--namespace=data');
  });
});

describe.skipIf(!posix)('a picker forbidden by RBAC', () => {
  it("names `get` and `list` on pods and services in the namespace, not port-forward's permission (review of #503, L4)", async () => {
    await expect(
      kubeTargets(
        KUBECTL,
        { kubeconfig: null, context: 'staging', namespace: 'data' },
        deps({ FAKE_CLOUD_FAIL: 'denied' }),
      ),
    ).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      data: { reason: 'denied' },
      hint: 'Your Kubernetes user needs `get` and `list` on pods and services in `data`.',
    });
  });
});

describe.skipIf(!posix)('kubeServer', () => {
  it("reads the context's server host and port, 443 by default", async () => {
    expect(await kubeServer(KUBECTL, null, 'staging', deps())).toEqual({
      host: 'staging.k8s.example.com',
      port: 6443,
      protocol: 'https',
    });
    expect(
      await kubeServer(KUBECTL, null, 'arn:aws:eks:eu-west-1:123456789012:cluster/prod', deps()),
    ).toEqual({
      host: 'ABCDEF0123456789.gr7.eu-west-1.eks.amazonaws.com'.toLowerCase(),
      port: 443,
      protocol: 'https',
    });
  });

  it('reads an http:// server as port 80, plain tcp (review of #503, L5)', async () => {
    const plain = ownConfig([{ command: 'aws' }], 'http://plain.example.com');
    expect(await kubeServer(KUBECTL, plain, 'c0', deps())).toEqual({
      host: 'plain.example.com',
      port: 80,
      protocol: 'tcp',
    });
  });
});

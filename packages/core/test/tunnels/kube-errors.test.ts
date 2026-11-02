import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { classifyCloudFailure } from '#core/tunnels/errors';
import { kubeTunnelSpec, type KubeTunnelConfig } from '#core/tunnels/kubernetes';
import { startCloudTunnel } from '#core/tunnels/supervisor';

// WP 5.19 review focus 4: each way kubectl fails a port-forward (§3.9's `kubectl` rows) gets its reason and a hint
// that names the next step, through the fake.

const posix = process.platform !== 'win32';
const KUBECTL = path.join(import.meta.dirname, 'fixtures', 'bin', 'kubectl');
const CONFIG: KubeTunnelConfig = {
  kind: 'kubernetes',
  kubeconfig: null,
  context: 'staging',
  namespace: 'data',
  resource: { kind: 'service', name: 'postgres' },
  remotePort: 5432,
};

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-kube-errors-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const failure = (env: Record<string, string>) =>
  startCloudTunnel(
    kubeTunnelSpec(CONFIG, {
      launch: { tool: 'kubectl', program: KUBECTL, prefixArgs: [], configured: false },
      kubeconfig: null,
      connectionId: 'c1',
      env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: temp, ...env },
      home: temp,
    }),
    {
      tracked: { add: () => undefined, remove: () => undefined, list: () => [], clear: () => undefined },
      logger: {
        error: () => undefined,
        warn: () => undefined,
        info: () => undefined,
        debug: () => undefined,
      },
      socket: () => new net.Socket(),
      waitMs: 5_000,
      onEvent: () => undefined,
      signal: new AbortController().signal,
      readyTimeoutMs: 15_000,
    },
  ).then(
    () => {
      throw new Error('expected the tunnel to fail');
    },
    (error: unknown) => error as { code: string; hint?: string; data?: object },
  );

describe.skipIf(!posix)('kubectl failures through the fake', () => {
  it.each<[string, string, RegExp]>([
    ['denied', 'denied', /pods\/portforward.*data/],
    ['targetNotFound', 'targetNotFound', /pod or service name/i],
    ['profileMissing', 'profileMissing', /context/i],
    ['signInExpired', 'signInExpired', /[Ss]ign in/],
    ['execFailed', 'signInExpired', /[Ss]ign in/],
    ['targetUnreachable', 'targetUnreachable', /API server/],
  ])('%s gets reason %s and a hint naming the next step', async (knob, reason, hint) => {
    const error = await failure({ FAKE_CLOUD_FAIL: knob });
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { phase: 'tunnel', tool: 'kubectl', reason } });
    expect(error.hint).toMatch(hint);
  });
});

describe("kubectl's rows (review of #503, L3 and L4)", () => {
  it.each([
    'error: unable to forward port because pod is not running. Current status=Pending',
    'error: timed out waiting for the condition',
  ])('reads "%s" as a pod that isn\'t running', (stderr) => {
    expect(classifyCloudFailure('kubectl', 'tunnel', stderr)).toEqual({
      reason: 'targetUnreachable',
      hint: "The pod isn't running: check it with `kubectl get pods`.",
    });
  });

  it('names the permission the failing action needs: listing for the pickers, port-forward for the tunnel', () => {
    const forbidden =
      'Error from server (Forbidden): pods is forbidden: User "me" cannot list resource "pods"';
    expect(classifyCloudFailure('kubectl', 'tunnel', forbidden, { namespace: 'data' })?.hint).toBe(
      'Your Kubernetes user needs `create` on `pods/portforward` in `data`.',
    );
    expect(
      classifyCloudFailure('kubectl', 'tunnel', forbidden, { namespace: 'data', picker: true })?.hint,
    ).toBe('Your Kubernetes user needs `get` and `list` on pods and services in `data`.');
    expect(classifyCloudFailure('kubectl', 'tunnel', forbidden, { picker: true })?.hint).toBe(
      'Your Kubernetes user needs `get` and `list` on pods and services in the namespace.',
    );
  });
});

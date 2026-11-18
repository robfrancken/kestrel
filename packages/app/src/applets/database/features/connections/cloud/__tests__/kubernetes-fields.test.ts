import { suiteError, SuiteErrorException, type KubeContext } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  mountConnections,
  settle,
  type,
  waitFor,
  watchCalls,
  watchRequests,
  type TestApp,
} from '#app/applets/database/features/connections/__tests__/helpers';
import { answerCore, chooseTunnel, input, newPostgres, optionValues, savedNamed } from './helpers';

// WP 5.19 PR 7 (plan §3.10, Q9 and change 8): the Kubernetes fields, filled from the core's pickers in order, and a
// context that signs in with a command, which lists nothing until the user has seen that command.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const PICKERS = ['connections.cloud.kubeNamespaces', 'connections.cloud.kubeTargets'];

async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

describe('the Kubernetes fields', () => {
  it('fill from the core’s pickers and narrow in order', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await newPostgres('via-kube');
    await chooseTunnel('kubernetes');
    expect(byTestId('connections.cloud.explain.kubernetes')?.textContent).toContain('kubeconfig');
    await until(() => optionValues('connections.cloud.kube.target').includes('service/postgres'));
    expect(optionValues('connections.cloud.kube.context')).toEqual(['kind-dev', 'eks-staging']);
    expect(input('connections.cloud.kube.context').value).toBe('kind-dev');
    expect(optionValues('connections.cloud.kube.namespace')).toEqual(['default', 'data', 'kube-system']);
    expect(input('connections.cloud.kube.namespace').value).toBe('default');
    expect(optionValues('connections.cloud.kube.target')).toEqual(['', 'service/postgres', 'pod/postgres-0']);
    expect(requests.find((r) => r.method === 'connections.cloud.kubeNamespaces')?.params).toEqual({
      kubeconfig: null,
      context: 'kind-dev',
    });

    await type(input('connections.cloud.kube.namespace'), 'data');
    await until(() =>
      requests.some(
        (r) =>
          r.method === 'connections.cloud.kubeTargets' &&
          (r.params as { namespace: string }).namespace === 'data',
      ),
    );
    await settle(20);
    await type(input('connections.cloud.kube.target'), 'service/postgres');
    expect(input('connections.cloud.kube.remotePort').value).toBe('5432');
    await click('connections.form.save');
    expect(savedNamed(app, 'via-kube')?.tunnel).toEqual({
      kind: 'kubernetes',
      kubeconfig: null,
      context: 'kind-dev',
      namespace: 'data',
      resource: { kind: 'service', name: 'postgres' },
      remotePort: 5432,
    });
  });

  it('lists the contexts of a kubeconfig picked through the key-file grant', async () => {
    app = await mountConnections();
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/Users/me/kube/staging']);
    const requests = watchRequests(app);
    await newPostgres();
    await chooseTunnel('kubernetes');
    await click('connections.cloud.kube.kubeconfig.browse');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ grant: 'key' }));
    await until(() =>
      requests.some(
        (r) =>
          r.method === 'connections.cloud.kubeContexts' &&
          (r.params as { kubeconfig: string | null }).kubeconfig === '/Users/me/kube/staging',
      ),
    );
  });

  it('turns the namespace into a text field when the namespaces aren’t listable', async () => {
    app = await mountConnections();
    answerCore(app, { 'connections.cloud.kubeNamespaces': () => ({ namespaces: [], listable: false }) });
    const requests = watchRequests(app);
    await newPostgres();
    await chooseTunnel('kubernetes');
    await until(() => byTestId('connections.cloud.kube.namespace')?.tagName === 'INPUT');
    await type(input('connections.cloud.kube.namespace'), 'data');
    await until(() =>
      requests.some(
        (r) =>
          r.method === 'connections.cloud.kubeTargets' &&
          (r.params as { namespace: string }).namespace === 'data',
      ),
    );
  });

  it('shows the command a context signs in with as text', async () => {
    app = await mountConnections();
    const exec: KubeContext = {
      name: 'odd',
      cluster: 'odd',
      namespace: null,
      current: true,
      signIn: { command: './aws', args: ['--token', '••••', '<b>bold</b>'] },
    };
    answerCore(app, { 'connections.cloud.kubeContexts': () => ({ contexts: [exec] }) });
    await newPostgres();
    await chooseTunnel('kubernetes');
    const signIn = await waitFor('connections.cloud.kube.signIn');
    expect(signIn.textContent).toContain('./aws --token •••• <b>bold</b>');
    expect(signIn.querySelector('b')).toBeNull();
    expect(byTestId('connections.cloud.kube.loadNamespaces')).not.toBeNull();
  });

  it('lists nothing for a context that signs in with a command until Load namespaces is pressed', async () => {
    app = await mountConnections();
    const calls = watchCalls(app);
    await newPostgres();
    await chooseTunnel('kubernetes');
    await until(() => optionValues('connections.cloud.kube.target').includes('service/postgres'));
    const before = calls.length;
    await type(input('connections.cloud.kube.context'), 'eks-staging');
    const signIn = await waitFor('connections.cloud.kube.signIn');
    expect(signIn.textContent).toContain('aws --region eu-west-1 eks get-token');
    expect(signIn.textContent).toContain('--token ••••');
    // Typing a namespace doesn't list its targets either, before the press.
    await type(input('connections.cloud.kube.namespace'), 'data');
    await settle(400);
    expect(calls.slice(before).filter((method) => PICKERS.includes(method))).toEqual([]);

    await click('connections.cloud.kube.loadNamespaces');
    await until(() => calls.slice(before).includes('connections.cloud.kubeTargets'));
    expect(calls.slice(before)).toContain('connections.cloud.kubeNamespaces');
    expect(byTestId('connections.cloud.kube.loadNamespaces')).toBeNull();
  });

  it('marks the field of a cloudField error from a picker', async () => {
    app = await mountConnections();
    answerCore(app, {
      'connections.cloud.kubeContexts': () => {
        throw new SuiteErrorException(
          suiteError('INVALID_INPUT', "kubeconfig isn't valid", {
            data: { reason: 'cloudField', problems: [{ field: 'kubeconfig', reason: 'optionLike' }] },
          }),
        );
      },
    });
    await newPostgres();
    await chooseTunnel('kubernetes');
    await settle(50);
    expect(byTestId('connections.form.error.tunnel.kubeconfig')?.textContent).toContain('option');
  });

  it('shows a picker’s other failures under the Kubernetes fields', async () => {
    app = await mountConnections();
    const requests = watchRequests(app, ['connections.cloud.kubeContexts']);
    await newPostgres();
    await chooseTunnel('kubernetes');
    await settle(50);
    expect(requests.some((r) => r.method === 'connections.cloud.kubeContexts')).toBe(true);
    expect(byTestId('connections.cloud.kube.error')).not.toBeNull();
  });
});

import type { DriverInfo } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  overrideCore,
  settle,
  type,
  waitFor,
  type TestApp,
} from '#app/applets/database/features/connections/__tests__/helpers';
import { useConnectionsUiStore } from '#app/applets/database/features/connections/stores/ui';
import { chooseTunnel, chosen, input, newPostgres, offered, savedNamed } from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// WP 5.19 PR 7 (plan §3.10): the cloud tunnel section of the connection form, and its AWS SSM fields.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const SSM_FIELDS = ['target', 'remoteHost', 'remotePort', 'profile', 'region', 'useAccessKey'];

const ssmTunnel = {
  kind: 'awsSsm' as const,
  target: 'i-0123456789abcdef0',
  remoteHost: 'shop.cluster.eu-west-1.rds.amazonaws.com',
  remotePort: 3306,
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  profile: null,
  region: 'eu-west-1',
};

describe('the cloud tunnel section', () => {
  it('shows the SSM fields when chosen, disables SSH with a note, and saves the tunnel', async () => {
    app = await mountConnections();
    await newPostgres('via-ssm');
    expect(chosen('connections.cloud.tunnel.kind')).toBe('none');
    await chooseTunnel('awsSsm');
    for (const field of SSM_FIELDS) expect(byTestId(`connections.cloud.ssm.${field}`), field).not.toBeNull();
    expect(byTestId('connections.cloud.explain.awsSsm')?.textContent).toContain('~/.aws');
    expect((byTestId('connections.form.ssh.enabled') as HTMLButtonElement).disabled).toBe(true);
    expect(byTestId('connections.form.ssh.cloudNote')).not.toBeNull();

    await type(input('connections.cloud.ssm.target'), 'i-0123456789abcdef0');
    await type(input('connections.cloud.ssm.profile'), 'staging-admin');
    await type(input('connections.cloud.ssm.region'), 'eu-west-1');
    await click('connections.form.save');
    expect(savedNamed(app, 'via-ssm')?.tunnel).toEqual({
      kind: 'awsSsm',
      target: 'i-0123456789abcdef0',
      remoteHost: 'db.internal',
      remotePort: 5432,
      accessKeyId: null,
      profile: 'staging-admin',
      region: 'eu-west-1',
    });
  });

  it('disables the tunnel select while SSH hops are set', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.ssh.enabled');
    expect(offered('connections.cloud.tunnel.kind')).toEqual([]);
    expect(byTestId('connections.cloud.tunnel.conflict')).not.toBeNull();
    await click('connections.form.ssh.enabled');
    expect(offered('connections.cloud.tunnel.kind')).toEqual(['none', 'awsSsm', 'kubernetes']);
  });

  // UI bug hunt, finding 14: the Kubernetes card's line under its title said "port-forward" again.
  it("says what the Kubernetes tunnel does under its title, without repeating it", async () => {
    app = await mountConnections();
    await newPostgres();
    const help = await waitFor('connections.cloud.tunnel.kind.kubernetes.help');
    expect(help.textContent?.trim()).toBe('Through kubectl to a service or pod');
    expect(help.closest('[data-slot="radio-card"]')?.textContent?.split('port-forward')).toHaveLength(2);
  });

  it('keeps the remote host and port in step with Host and Port until they are edited', async () => {
    app = await mountConnections();
    await newPostgres();
    await chooseTunnel('awsSsm');
    expect(input('connections.cloud.ssm.remoteHost').value).toBe('db.internal');
    expect(input('connections.cloud.ssm.remotePort').value).toBe('5432');
    await type(input('connections.form.field.host'), 'db2.internal');
    await type(input('connections.form.field.port'), '6543');
    expect(input('connections.cloud.ssm.remoteHost').value).toBe('db2.internal');
    expect(input('connections.cloud.ssm.remotePort').value).toBe('6543');

    await type(input('connections.cloud.ssm.remoteHost'), 'rds.internal');
    await type(input('connections.form.field.host'), 'db3.internal');
    await type(input('connections.form.field.port'), '7000');
    expect(input('connections.cloud.ssm.remoteHost').value).toBe('rds.internal');
    expect(input('connections.cloud.ssm.remotePort').value).toBe('7000');
    await type(input('connections.cloud.ssm.remotePort'), '5433');
    await type(input('connections.form.field.port'), '7001');
    expect(input('connections.cloud.ssm.remotePort').value).toBe('5433');
  });

  it('reveals the cloudSecret field for an access key, never showing a stored value', async () => {
    app = await mountConnections();
    const shop = app.mock.state.connection(CONNECTION_IDS.stagingShop);
    shop.tunnel = { ...ssmTunnel };
    shop.storedSecrets = [...shop.storedSecrets, 'cloudSecret'];
    useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.stagingShop });
    await waitFor('connections.cloud.ssm.accessKeyId');
    expect(input('connections.cloud.ssm.accessKeyId').value).toBe('AKIAIOSFODNN7EXAMPLE');
    expect(byTestId('connections.cloud.ssm.profile')).toBeNull();
    const secret = byTestId('connections.cloud.ssm.secret')?.querySelector('input');
    expect(secret?.getAttribute('data-testid')).toBe('connections.form.secret.cloudSecret');
    expect(secret?.value).toBe('');
    expect(secret?.placeholder).toBe('Saved — type to replace');
    expect(byTestId('connections.form.secret.cloudSecret.saved')).not.toBeNull();
  });

  it('asks for the access key id and its secret once the access key is chosen, and stores the secret', async () => {
    app = await mountConnections();
    await newPostgres('with-key');
    await chooseTunnel('awsSsm');
    expect(byTestId('connections.form.secret.cloudSecret')).toBeNull();
    await type(input('connections.cloud.ssm.target'), 'i-0123456789abcdef0');
    await click('connections.cloud.ssm.useAccessKey');
    expect(byTestId('connections.cloud.ssm.profile')).toBeNull();
    expect(off('connections.form.save')).toBe(true);
    await type(input('connections.cloud.ssm.accessKeyId'), 'AKIAIOSFODNN7EXAMPLE');
    await type(input('connections.form.secret.cloudSecret'), 'wJalrXUtnFEMI/K7MDENG');
    await click('connections.form.save');
    const saved = savedNamed(app, 'with-key');
    expect(saved?.tunnel).toMatchObject({ accessKeyId: 'AKIAIOSFODNN7EXAMPLE', profile: null });
    expect(saved?.storedSecrets).toContain('cloudSecret');
  });

  it('keeps a saved connection’s cloud tunnel and sign-in when it is edited', async () => {
    app = await mountConnections();
    const shop = app.mock.state.connection(CONNECTION_IDS.stagingShop);
    shop.tunnel = { ...ssmTunnel, accessKeyId: null, profile: 'default' };
    shop.auth = { kind: 'awsRdsIam', accessKeyId: null, profile: 'default', region: 'eu-west-1' };
    useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.stagingShop });
    await waitFor('connections.cloud.ssm.target');
    expect(input('connections.cloud.ssm.remoteHost').value).toBe(ssmTunnel.remoteHost);
    await type(input('connections.form.name'), 'staging-shop-renamed');
    await click('connections.form.save');
    const saved = app.mock.state.connection(CONNECTION_IDS.stagingShop);
    expect(saved.name).toBe('staging-shop-renamed');
    expect(saved.tunnel).toEqual({ ...ssmTunnel, accessKeyId: null, profile: 'default' });
    expect(saved.auth).toEqual({
      kind: 'awsRdsIam',
      accessKeyId: null,
      profile: 'default',
      region: 'eu-west-1',
    });
  });

  it('is not offered for an engine without a host', async () => {
    app = await mountConnections();
    await newPostgres();
    await chooseTunnel('awsSsm');
    await click('connections.form.engine.sqlite');
    expect(byTestId('connections.cloud.tunnel.kind')).toBeNull();
    await click('connections.form.engine.postgres');
    expect(chosen('connections.cloud.tunnel.kind')).toBe('none');
  });

  // The ClickHouse brief (item 5): through a tunnel, ClickHouse speaks plain HTTP to the server's HTTP port.
  it('tells a ClickHouse connection to forward to the server’s HTTP port (8123)', async () => {
    app = await mountConnections();
    const drivers = await app.shell.featureContext.core.drivers.list();
    const postgres = drivers.find((driver) => driver.engine === 'postgres') as DriverInfo;
    overrideCore(app, {
      'drivers.list': () => [
        ...drivers,
        { ...postgres, engine: 'clickhouse', displayName: 'ClickHouse', defaultPort: 8443 },
      ],
    });
    await newPostgres();
    await click('connections.form.engine.clickhouse');
    await chooseTunnel('awsSsm');
    expect(byTestId('connections.cloud.ssm.httpPort')?.textContent).toContain('8123');
    await chooseTunnel('kubernetes');
    await settle(50);
    expect(byTestId('connections.cloud.kube.httpPort')?.textContent).toContain('8123');
    await click('connections.form.engine.postgres');
    expect(byTestId('connections.cloud.kube.httpPort')).toBeNull();
  });
});

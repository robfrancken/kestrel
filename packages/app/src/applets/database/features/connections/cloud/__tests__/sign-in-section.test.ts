import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  click,
  mountConnections,
  settle,
  type,
  type TestApp,
  waitFor,
} from '#app/applets/database/features/connections/__tests__/helpers';
import { chooseTunnel, input, newPostgres, offered, savedNamed } from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// WP 5.19 PR 7 (plan §3.10): "Sign in with" a cloud identity instead of a password, and the field errors the core
// (and the mock) send back for a cloud field as INVALID_INPUT with `reason: 'cloudField'`. B10 (2.75.0): Google Cloud
// SQL IAM through the Cloud SQL Auth Proxy, and Redshift IAM.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const saveDisabled = (): boolean => off('connections.form.save');

async function chooseSignIn(
  kind: 'password' | 'awsRdsIam' | 'azureEntra' | 'gcpCloudSqlIam' | 'awsRedshiftIam',
): Promise<void> {
  await click(`connections.cloud.signIn.kind.${kind}`);
  await settle(20);
}

describe('the sign-in section', () => {
  // Board NebAdd, adjusted: the password is the obvious way in, so the choice folds under More, unless the host or the
  // engine is plainly a cloud's.
  it('folds under More for a plain host, and comes up beside the fields for a cloud host', async () => {
    app = await mountConnections();
    await click('connections.welcome.new');
    await waitFor('connections.form.body');
    const more = (): string | null | undefined =>
      byTestId('connections.form.more.toggle')?.getAttribute('aria-expanded');
    await type(input('connections.form.field.host'), 'db.internal');
    expect(more()).toBe('false');
    expect(byTestId('connections.cloud.signIn.kind')).toBeNull();
    await type(input('connections.form.field.host'), 'shop.abc123.eu-west-1.rds.amazonaws.com');
    expect(more()).toBe('false');
    expect(byTestId('connections.cloud.signIn.kind')).not.toBeNull();
  });

  it('AWS IAM hides the password field and moves TLS from prefer to require, saying so', async () => {
    app = await mountConnections();
    await newPostgres('iam-db');
    expect(input('connections.form.tls.mode').value).toBe('prefer');
    expect(offered('connections.cloud.signIn.kind')).toEqual([
      'password',
      'awsRdsIam',
      'azureEntra',
      'gcpCloudSqlIam',
    ]);
    await chooseSignIn('awsRdsIam');
    expect(byTestId('connections.form.secret.dbPassword')).toBeNull();
    expect(byTestId('connections.form.passwordBySignIn')?.textContent).toContain('AWS IAM');
    expect(input('connections.form.tls.mode').value).toBe('require');
    expect(byTestId('connections.cloud.signIn.tlsNote')?.textContent).toContain('Require');
    expect(byTestId('connections.cloud.explain.awsRdsIam')?.textContent).toContain('15 minutes');
    await type(input('connections.cloud.signIn.region'), 'eu-west-1');
    await click('connections.form.save');
    expect(savedNamed(app, 'iam-db')?.auth).toEqual({
      kind: 'awsRdsIam',
      accessKeyId: null,
      profile: null,
      region: 'eu-west-1',
    });
    expect(savedNamed(app, 'iam-db')?.ssl.mode).toBe('require');
  });

  it('isn’t offered for SQLite, and only AWS IAM is for MariaDB', async () => {
    app = await mountConnections();
    await newPostgres();
    await click('connections.form.engine.sqlite');
    expect(byTestId('connections.cloud.signIn.kind')).toBeNull();
    await click('connections.form.engine.mariadb');
    expect(offered('connections.cloud.signIn.kind')).toEqual(['password', 'awsRdsIam']);
  });

  it('Azure Entra ID moves TLS to verify-full', async () => {
    app = await mountConnections();
    await newPostgres();
    await chooseSignIn('azureEntra');
    expect(input('connections.form.tls.mode').value).toBe('verify-full');
    expect(byTestId('connections.cloud.signIn.tlsNote')?.textContent).toContain(
      'verify the CA and host name',
    );
    expect(byTestId('connections.cloud.explain.azureEntra')?.textContent).toContain('az login');
  });

  it('Entra’s client secret asks for the tenant and client ids, and its secret', async () => {
    app = await mountConnections();
    await newPostgres('entra-db');
    await chooseSignIn('azureEntra');
    expect(byTestId('connections.cloud.entra.tenantId')).toBeNull();
    await type(input('connections.cloud.entra.method'), 'clientSecret');
    expect(byTestId('connections.cloud.entra.secret')?.querySelector('input')?.dataset['testid']).toBe(
      'connections.form.secret.cloudSecret',
    );
    expect(saveDisabled()).toBe(true);
    await type(input('connections.cloud.entra.tenantId'), 'contoso.onmicrosoft.com');
    await type(input('connections.cloud.entra.clientId'), '00000000-0000-0000-0000-000000000001');
    expect(saveDisabled()).toBe(false);
    await click('connections.form.save');
    expect(savedNamed(app, 'entra-db')?.auth).toEqual({
      kind: 'azureEntra',
      tenantId: 'contoso.onmicrosoft.com',
      clientId: '00000000-0000-0000-0000-000000000001',
      method: 'clientSecret',
    });
  });

  it('marks the field of a cloudField error from the core', async () => {
    app = await mountConnections();
    await newPostgres('bad-iam');
    await chooseSignIn('awsRdsIam');
    await type(input('connections.cloud.signIn.profile'), '-x');
    await type(input('connections.form.field.user'), '--endpoint-url=x');
    await click('connections.form.save');
    expect(byTestId('connections.form.error.auth.profile')?.textContent).toContain('option');
    expect(byTestId('connections.form.error.user')?.textContent).toContain('option');
    expect(savedNamed(app, 'bad-iam')).toBeUndefined();
    // Editing the field clears its mark.
    await type(input('connections.cloud.signIn.profile'), 'default');
    expect(byTestId('connections.form.error.auth.profile')).toBeNull();
  });

  it('shares the AWS profile, region and access key with an SSM tunnel', async () => {
    app = await mountConnections();
    await newPostgres('shared-aws');
    await chooseTunnel('awsSsm');
    await chooseSignIn('awsRdsIam');
    expect(byTestId('connections.cloud.signIn.shared')).not.toBeNull();
    expect(byTestId('connections.cloud.signIn.profile')).toBeNull();
    await type(input('connections.cloud.ssm.target'), 'i-0123456789abcdef0');
    await type(input('connections.cloud.ssm.profile'), 'staging-admin');
    await type(input('connections.cloud.ssm.region'), 'eu-west-1');
    await click('connections.form.save');
    expect(savedNamed(app, 'shared-aws')?.auth).toEqual({
      kind: 'awsRdsIam',
      accessKeyId: null,
      profile: 'staging-admin',
      region: 'eu-west-1',
    });
  });

  it('Google Cloud SQL IAM hides Host and Port, moves TLS to Off, and asks for the instance', async () => {
    app = await mountConnections();
    await newPostgres('sql-db');
    await chooseSignIn('gcpCloudSqlIam');
    expect(byTestId('connections.form.field.host')).toBeNull();
    expect(byTestId('connections.form.field.port')).toBeNull();
    expect(byTestId('connections.form.field.user')).not.toBeNull();
    expect(input('connections.form.tls.mode').value).toBe('disable');
    expect(byTestId('connections.cloud.signIn.tlsNote')?.textContent).toContain('Cloud SQL Auth Proxy');
    expect(byTestId('connections.cloud.explain.gcpCloudSqlIam')?.textContent).toContain(
      'application-default login',
    );
    await type(input('connections.cloud.cloudSql.instance'), 'shop-db');
    expect(byTestId('connections.form.error.auth.instance')?.textContent).toContain(
      'project:region:instance',
    );
    expect(saveDisabled()).toBe(true);
    await type(input('connections.cloud.cloudSql.instance'), 'shop-prod:europe-west4:shop-db');
    await type(input('connections.cloud.cloudSql.ipType'), 'private');
    await click('connections.form.save');
    expect(savedNamed(app, 'sql-db')?.auth).toEqual({
      kind: 'gcpCloudSqlIam',
      instance: 'shop-prod:europe-west4:shop-db',
      ipType: 'private',
    });
    expect(savedNamed(app, 'sql-db')?.ssl.mode).toBe('disable');
  });

  it('Redshift IAM hides User, moves TLS to require, and asks for a cluster or a workgroup', async () => {
    app = await mountConnections();
    await newPostgres('rs-db');
    await click('connections.form.engine.redshift');
    await settle(20);
    expect(offered('connections.cloud.signIn.kind')).toEqual(['password', 'awsRedshiftIam']);
    await chooseSignIn('awsRedshiftIam');
    expect(byTestId('connections.form.field.user')).toBeNull();
    expect(byTestId('connections.form.field.host')).not.toBeNull();
    expect(input('connections.form.tls.mode').value).toBe('require');
    expect(byTestId('connections.cloud.explain.awsRedshiftIam')?.textContent).toContain('Redshift names');
    await type(input('connections.cloud.redshift.clusterId'), 'Analytics_1');
    expect(byTestId('connections.form.error.auth.target.clusterId')?.textContent).toContain('lowercase');
    await type(input('connections.cloud.redshift.target'), 'serverless');
    await type(input('connections.cloud.redshift.workgroup'), 'default-wg');
    await type(input('connections.cloud.signIn.region'), 'eu-west-1');
    await click('connections.form.save');
    expect(savedNamed(app, 'rs-db')?.auth).toEqual({
      kind: 'awsRedshiftIam',
      target: { kind: 'serverless', workgroup: 'default-wg' },
      accessKeyId: null,
      profile: null,
      region: 'eu-west-1',
    });
  });
});

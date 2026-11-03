import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  click,
  mountConnections,
  settle,
  type,
  type TestApp,
} from '#app/applets/database/features/connections/__tests__/helpers';
import { chooseTunnel, input, newPostgres, optionValues, savedNamed } from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// WP 5.19 PR 7 (plan §3.10): "Sign in with" a cloud identity instead of a password, and the field errors the core
// (and the mock) send back for a cloud field as INVALID_INPUT with `reason: 'cloudField'`.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const saveDisabled = (): boolean => off('connections.form.save');

async function chooseSignIn(kind: 'password' | 'awsRdsIam' | 'azureEntra'): Promise<void> {
  await type(input('connections.cloud.signIn.kind'), kind);
  await settle(20);
}

describe('the sign-in section', () => {
  it('AWS IAM hides the password field and moves TLS from prefer to require, saying so', async () => {
    app = await mountConnections();
    await newPostgres('iam-db');
    expect(input('connections.form.tls.mode').value).toBe('prefer');
    expect(optionValues('connections.cloud.signIn.kind')).toEqual(['password', 'awsRdsIam', 'azureEntra']);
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
    expect(optionValues('connections.cloud.signIn.kind')).toEqual(['password', 'awsRdsIam']);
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
});

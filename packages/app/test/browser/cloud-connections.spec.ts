import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, test } from './_harness';

// WP 5.19 PR 7 (plan §3.10): the connection form's cloud tunnel and sign-in sections against the mock core. An SSM
// connection is filled, tested and saved; a Kubernetes one is filled through the pickers; and without the Session
// Manager plugin (`cloudToolsMissing`) the form says how to get it. Screenshots go to test-results/.

// The first page load waits for Vite to optimise dependencies.
test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

async function press(page: Page, testId: string, key = 'Enter'): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press(key);
}

async function typeInto(page: Page, testId: string, text: string): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}

/** Opens the form for a new Postgres connection with a name, a host and a user. */
async function newPostgres(page: Page, name: string): Promise<void> {
  await press(page, 'connections.welcome.new');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  await typeInto(page, 'connections.form.name', name);
  await typeInto(page, 'connections.form.field.host', 'db.internal');
  await typeInto(page, 'connections.form.field.user', 'app');
  // Sign-in and the cloud tunnel fold under "More" for a plain host (board NebAdd).
  await page.getByTestId('connections.form.more.toggle').click();
}

test('fills, tests and saves a connection through an AWS SSM tunnel with AWS IAM sign-in', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await newPostgres(page, 'orders-ssm');

  await page.getByTestId('connections.cloud.tunnel.kind.awsSsm').click();
  await expect(page.getByTestId('connections.form.ssh.enabled')).toBeDisabled();
  await expect(page.getByTestId('connections.form.ssh.cloudNote')).toBeVisible();
  await expect(page.getByTestId('connections.cloud.ssm.remoteHost')).toHaveValue('db.internal');
  await typeInto(page, 'connections.cloud.ssm.target', 'i-0123456789abcdef0');
  await typeInto(page, 'connections.cloud.ssm.profile', 'staging-admin');
  await typeInto(page, 'connections.cloud.ssm.region', 'eu-west-1');
  await expect(page.getByTestId('connections.cloud.tools.aws')).toContainText('/opt/homebrew/bin/aws');
  await expect(page.getByTestId('connections.cloud.tools.sessionManagerPlugin')).toContainText('1.2.707.0');

  await page.getByTestId('connections.cloud.signIn.kind.awsRdsIam').click();
  await expect(page.getByTestId('connections.form.secret.dbPassword')).toHaveCount(0);
  await expect(page.getByTestId('connections.form.tls.mode')).toHaveValue('require');
  await expect(page.getByTestId('connections.cloud.signIn.shared')).toBeVisible();
  await page.getByTestId('connections.cloud.signIn.shared').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('cloud-ssm-form.png') });

  await press(page, 'connections.form.test');
  const result = page.getByTestId('connections.test.result');
  await expect(result).toContainText('Cloud tunnel');
  await expect(result).toContainText('i-0123456789abcdef0 to db.internal:5432');
  await expect(result).toContainText('Sign-in token');
  await expect(result).toContainText('Ready');

  await press(page, 'connections.form.save');
  await expect(page.getByTestId('connections.form')).toBeHidden();
  await expect(
    page.locator('[data-testid^="connections.tree.row."]').filter({ hasText: 'orders-ssm' }).first(),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test('fills a Kubernetes connection through the context, namespace and target pickers', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await newPostgres(page, 'orders-kube');

  await page.getByTestId('connections.cloud.tunnel.kind.kubernetes').click();
  await expect(page.getByTestId('connections.cloud.kube.context')).toHaveValue('kind-dev');
  await expect(page.getByTestId('connections.cloud.tools.kubectl')).toContainText('1.34.1');
  await page.getByTestId('connections.cloud.kube.namespace').selectOption('data');
  await page.getByTestId('connections.cloud.kube.target').selectOption('service/postgres');
  await expect(page.getByTestId('connections.cloud.kube.remotePort')).toHaveValue('5432');

  // A context that signs in with a command lists nothing until the user has seen it and pressed Load namespaces.
  await page.getByTestId('connections.cloud.kube.context').selectOption('eks-staging');
  await expect(page.getByTestId('connections.cloud.kube.signIn')).toContainText(
    'aws --region eu-west-1 eks get-token',
  );
  await expect(page.getByTestId('connections.cloud.kube.namespace')).toHaveJSProperty('tagName', 'INPUT');
  await page.getByTestId('connections.cloud.kube.loadNamespaces').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('cloud-kube-sign-in.png') });
  await press(page, 'connections.cloud.kube.loadNamespaces');
  await expect(page.getByTestId('connections.cloud.kube.namespace')).toHaveJSProperty('tagName', 'SELECT');
  await page.getByTestId('connections.cloud.kube.target').selectOption('pod/postgres-0');

  await press(page, 'connections.form.save');
  await expect(page.getByTestId('connections.form')).toBeHidden();
  expect(errors).toEqual([]);
});

test('says how to get a missing Session Manager plugin', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'cloudToolsMissing', errors });
  await newPostgres(page, 'no-plugin');
  await page.getByTestId('connections.cloud.tunnel.kind.awsSsm').click();
  const plugin = page.getByTestId('connections.cloud.tools.sessionManagerPlugin');
  await expect(plugin).toContainText("isn't installed");
  await expect(page.getByTestId('connections.cloud.tools.sessionManagerPlugin.install')).toBeVisible();
  await expect(page.getByTestId('connections.cloud.tools.sessionManagerPlugin.settings')).toBeVisible();
  await plugin.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('cloud-tools-missing.png') });
  expect(errors).toEqual([]);
});

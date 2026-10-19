import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { sshKeyFile } from '../seed/connections';
import { querySql } from '../seed/fixtures';
import { testEnv } from '../seed/test-env';
import { stubFileDialogs } from './helpers';

// The second smoke flow (WP 2.9 item 7), where the Docker environment runs (Linux CI, and any machine with
// `pnpm test:env:up`): open `pg-private` through two SSH hops, accepting each bastion's host key, and run SELECT 1.
// Each hop's key is chosen with its Browse…, which grants it as a key (ROB-121).

test.use({ requires: ['postgres', 'ssh'] });

test('open pg-private through two SSH hops, accepting the host keys, and run SELECT 1', async ({
  page,
  app,
  core,
}) => {
  const { welcome, prompts, explorer } = pagesFor(page);
  const { BASTION_A, BASTION_B, testCredentials } = await testEnv();
  const credentials = testCredentials();
  const keyFile = await sshKeyFile();

  const form = await welcome.newConnection();
  await form.engine('postgres');
  await form.name('pg-private');
  await form.fill({ host: 'pg-private', port: 5432, database: 'postgres', user: 'postgres' });
  await form.password(credentials.pgPassword);
  await form.ssh([
    { host: BASTION_A.host, port: BASTION_A.port, user: credentials.sshUser, auth: 'key' },
    { host: BASTION_B.host, port: BASTION_B.port, user: credentials.sshUser, auth: 'key' },
  ]);
  await stubFileDialogs(app, { open: [keyFile] });
  await form.chooseFile('ssh.0.keyFile', keyFile);
  await form.chooseFile('ssh.1.keyFile', keyFile);
  await form.save();

  await welcome.connect('pg-private');
  expect(await prompts.answerHostKey('acceptOnce')).toContain(String(BASTION_A.port));
  expect(await prompts.answerHostKey('acceptOnce')).toContain(BASTION_B.host);
  await explorer.expectConnected('pg-private');

  // Running SQL from the query tab arrives with WP 2.3a; until then the core client runs it on the same connection.
  const { connections } = await core.connections.list();
  const connection = connections.find((saved) => saved.name === 'pg-private');
  if (!connection) throw new Error('The saved connection is missing.');
  expect(await querySql(core, connection.id, 'SELECT 1')).toEqual([[1]]);
});

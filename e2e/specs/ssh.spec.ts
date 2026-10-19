import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { Page } from '@playwright/test';
import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import { pagesFor } from '../pages';
import { draft, saveConnection, sshKeyFile, sshPostgresConnection } from '../seed/connections';
import { querySql } from '../seed/fixtures';
import { testEnv } from '../seed/test-env';
import { closeApp, launchWith, newQuery, openNewWindow, pathPicker } from './helpers';

// SSH tunnels (00 §4 CONN-5, and CONN-7's SSH hops) through the Docker bastions: bastion-a → bastion-b → pg-private.
// Host-key changes are made in the app's own known-hosts store rather than with `pnpm test:env:swap-host-key`, which
// would rotate the shared bastions' keys under every other test using them.

test.use({ requires: ['postgres', 'ssh'] });

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as the bastion's pam_google_authenticator checks it. */
function totp(secretBase32: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secretBase32.replace(/=+$/, '').toUpperCase())
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Opens a connection and answers every host-key prompt with `decision`; resolves once the explorer shows it. */
async function connectAccepting(
  page: Page,
  name: string,
  decision: 'acceptOnce' | 'acceptAndSave',
): Promise<number> {
  const { welcome, prompts, explorer } = pagesFor(page);
  await welcome.connect(name);
  let answered = 0;
  for (;;) {
    await expect(prompts.hostKey.or(explorer.connectionName)).toBeVisible({ timeout: 30_000 });
    if (!(await prompts.hostKey.isVisible())) break;
    await prompts.answerHostKey(decision);
    answered += 1;
  }
  await explorer.expectConnected(name);
  return answered;
}

async function connectionId(core: CoreClient, name: string): Promise<string> {
  const found = (await core.connections.list()).connections.find((c) => c.name === name);
  if (!found) throw new Error(`No connection "${name}".`);
  return found.id;
}

test(
  'two hops to pg-private: a first-seen host key is asked for, saved, then trusted; a changed one is refused',
  { tag: ['@CONN-5', '@CONN-7'] },
  async ({ dataDir }) => {
    const { BASTION_A, BASTION_B } = await testEnv();
    const appDir = path.join(dataDir, 'hostkeys');
    // A home of its own, so the user's ~/.ssh/known_hosts plays no part.
    const home = path.join(dataDir, 'home');
    mkdirSync(home, { recursive: true });
    const env = { HOME: home };
    // First launch: test shows every hop, then connect and save both bastions' keys.
    let running = await launchWith(appDir, { env });
    try {
      const core = reconnectingCoreClient(running.page);
      await sshPostgresConnection(core, pathPicker(running.app, running.page), 'private');
      await reloadApp(running.page);
      const { welcome, form, prompts } = pagesFor(running.page);
      await welcome.edit('private');
      await form.startTest();
      for (;;) {
        await expect(prompts.hostKey.or(form.testOutcome()).first()).toBeVisible({ timeout: 30_000 });
        if (!(await prompts.hostKey.isVisible())) break;
        await prompts.answerHostKey('acceptOnce');
      }
      await expect(form.testSteps().filter({ hasText: /hop 1/i })).toHaveAttribute('data-status', 'ok');
      await expect(form.testSteps().filter({ hasText: /hop 2/i })).toHaveAttribute('data-status', 'ok');
      await form.cancel();
      expect(await connectAccepting(running.page, 'private', 'acceptAndSave')).toBe(2);
      expect(await querySql(core, await connectionId(core, 'private'), 'SELECT 1')).toEqual([[1]]);
      const saved = (await core.knownHosts.list()).filter((host) => host.source === 'suite');
      expect(saved.map((host) => host.host).sort()).toEqual([BASTION_A.host, BASTION_B.host].sort());
      core.close();
    } finally {
      await closeApp(running.app);
    }

    // Second launch: the saved keys are trusted, nothing is asked.
    running = await launchWith(appDir, { env, welcome: false });
    try {
      expect(await connectAccepting(await openNewWindow(running.app), 'private', 'acceptOnce')).toBe(0);
    } finally {
      await closeApp(running.app);
    }

    // The first bastion's key "changes": the store now holds another fingerprint for it.
    const db = new DatabaseSync(path.join(appDir, 'suite.db'));
    db.exec(
      "UPDATE known_hosts SET fingerprint_sha256 = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'",
    );
    db.close();
    running = await launchWith(appDir, { env, welcome: false });
    try {
      const { welcome, prompts } = pagesFor(await openNewWindow(running.app));
      await welcome.connect('private');
      await expect(welcome.openingError().or(prompts.hostKey).first()).toBeVisible({ timeout: 30_000 });
      await expect(welcome.opening()).toContainText(/host key/i);
      await expect(prompts.hostKey).toBeHidden();
    } finally {
      await closeApp(running.app);
    }
  },
);

test(
  'a private key with a passphrase, and password authentication',
  { tag: ['@CONN-5'] },
  async ({ page, core, pick }) => {
    const { BASTION_A, BASTION_B, PRIVATE_DATABASES, testCredentials, testEnvHome } = await testEnv();
    const credentials = testCredentials();
    const target = PRIVATE_DATABASES.find((database) => database.service === 'pg-private');
    if (!target) throw new Error('pg-private is missing.');
    const keyFile = path.join(testEnvHome(), 'ssh', 'id_ed25519_encrypted');
    await pick('key', [keyFile]);
    await saveConnection(
      core,
      draft('postgres', {
        name: 'passphrase',
        host: target.host,
        port: target.port,
        user: 'postgres',
        database: 'postgres',
        ssh: {
          hops: [
            {
              alias: null,
              host: BASTION_A.host,
              port: BASTION_A.port,
              user: credentials.sshUser,
              auth: 'key',
              keyFile,
            },
            {
              alias: null,
              host: BASTION_B.host,
              port: BASTION_B.port,
              user: credentials.sshUser,
              auth: 'password',
              keyFile: null,
            },
          ],
        },
        secrets: { dbPassword: credentials.pgPassword, 'sshPassword:1': credentials.sshPassword },
        secretPolicy: { dbPassword: 'store', 'sshPassphrase:0': 'ask', 'sshPassword:1': 'store' },
      }),
    );
    await reloadApp(page);
    const { welcome, prompts, explorer } = pagesFor(page);
    await welcome.connect('passphrase');
    for (;;) {
      await expect(prompts.hostKey.or(prompts.secret).or(explorer.connectionName).first()).toBeVisible({
        timeout: 30_000,
      });
      if (await prompts.hostKey.isVisible()) await prompts.answerHostKey('acceptOnce');
      else if (await prompts.secret.isVisible()) await prompts.answerSecret(credentials.keyPassphrase);
      else break;
    }
    await explorer.expectConnected('passphrase');
  },
);

test(
  'keyboard-interactive with a one-time code (suite2fa)',
  { tag: ['@CONN-5'] },
  async ({ page, core, pick }) => {
    const { BASTION_A, BASTION_B, PRIVATE_DATABASES, testCredentials } = await testEnv();
    const credentials = testCredentials();
    const keyFile = await sshKeyFile();
    await pick('key', [keyFile]);
    const target = PRIVATE_DATABASES.find((database) => database.service === 'pg-private');
    if (!target) throw new Error('pg-private is missing.');
    await saveConnection(
      core,
      draft('postgres', {
        name: 'two-factor',
        host: target.host,
        port: target.port,
        user: 'postgres',
        database: 'postgres',
        ssh: {
          hops: [
            {
              alias: null,
              host: BASTION_A.host,
              port: BASTION_A.port,
              user: credentials.twoFactorUser,
              auth: 'keyboardInteractive',
              keyFile: null,
            },
            {
              alias: null,
              host: BASTION_B.host,
              port: BASTION_B.port,
              user: credentials.sshUser,
              auth: 'key',
              keyFile,
            },
          ],
        },
        secrets: { dbPassword: credentials.pgPassword },
        secretPolicy: { dbPassword: 'store' },
      }),
    );
    await reloadApp(page);
    const { welcome, prompts, explorer } = pagesFor(page);
    await welcome.connect('two-factor');
    let rounds = 0;
    for (;;) {
      await expect(
        prompts.hostKey.or(prompts.keyboardInteractive).or(explorer.connectionName).first(),
      ).toBeVisible({ timeout: 30_000 });
      if (await prompts.hostKey.isVisible()) await prompts.answerHostKey('acceptOnce');
      else if (await prompts.keyboardInteractive.isVisible()) {
        rounds += 1;
        await prompts.answerKeyboardInteractiveBy((prompt) =>
          /code/i.test(prompt) ? totp(credentials.totpSecret) : credentials.twoFactorPassword,
        );
        await expect(prompts.keyboardInteractive).toBeHidden();
      } else break;
    }
    expect(rounds).toBeGreaterThan(0);
    await explorer.expectConnected('two-factor');
  },
);

test(
  'an ssh-agent, and ~/.ssh/config host aliases with ProxyJump',
  { tag: ['@CONN-5'] },
  async ({ dataDir }) => {
    const { BASTION_A, BASTION_B, PRIVATE_DATABASES, testCredentials } = await testEnv();
    const credentials = testCredentials();
    const target = PRIVATE_DATABASES.find((database) => database.service === 'pg-private');
    if (!target) throw new Error('pg-private is missing.');

    // An agent holding the test key, and a home whose ssh config names both bastions.
    const home = path.join(dataDir, 'home');
    mkdirSync(path.join(home, '.ssh'), { recursive: true });
    writeFileSync(
      path.join(home, '.ssh', 'config'),
      [
        'Host e2e-bastion-a',
        `  HostName ${BASTION_A.host}`,
        `  Port ${BASTION_A.port}`,
        `  User ${credentials.sshUser}`,
        'Host e2e-bastion-b',
        `  HostName ${BASTION_B.host}`,
        `  Port ${BASTION_B.port}`,
        `  User ${credentials.sshUser}`,
        '  ProxyJump e2e-bastion-a',
        '',
      ].join('\n'),
    );
    const socket = path.join(dataDir, 'agent.sock');
    const agent = spawn('ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' });
    try {
      await expect
        .poll(() => {
          try {
            execFileSync('ssh-add', ['-l'], {
              env: { ...process.env, SSH_AUTH_SOCK: socket },
              stdio: 'ignore',
            });
            return true;
          } catch (error) {
            // ssh-add -l exits 1 for an empty agent and 2 when it can't reach one.
            return (error as { status?: number }).status === 1;
          }
        })
        .toBe(true);
      execFileSync('ssh-add', [await sshKeyFile()], {
        env: { ...process.env, SSH_AUTH_SOCK: socket },
        stdio: 'ignore',
      });

      const { app, page } = await launchWith(path.join(dataDir, 'app'), {
        env: { HOME: home, SSH_AUTH_SOCK: socket },
      });
      try {
        const core = reconnectingCoreClient(page);
        await saveConnection(
          core,
          draft('postgres', {
            name: 'via-config',
            host: target.host,
            port: target.port,
            user: 'postgres',
            database: 'postgres',
            ssh: {
              hops: [
                { alias: 'e2e-bastion-b', host: null, port: null, user: null, auth: 'agent', keyFile: null },
              ],
            },
            secrets: { dbPassword: credentials.pgPassword },
            secretPolicy: { dbPassword: 'store' },
          }),
        );
        await reloadApp(page);
        // Two host keys: the alias's ProxyJump adds bastion-a in front of bastion-b.
        expect(await connectAccepting(page, 'via-config', 'acceptOnce')).toBe(2);
        core.close();
      } finally {
        await closeApp(app);
      }
    } finally {
      agent.kill();
    }
  },
);

test(
  'a dropped tunnel reconnects by itself, and the next query runs',
  { tag: ['@CONN-5'] },
  async ({ page, core, pick }) => {
    // A local TCP proxy in front of bastion-a: cutting its sockets drops the tunnel without touching the shared
    // bastions, while the proxy keeps listening for the reconnect.
    const { BASTION_A, BASTION_B, PRIVATE_DATABASES, testCredentials } = await testEnv();
    const sockets = new Set<Socket>();
    const proxy = createServer((client) => {
      const upstream = connect(BASTION_A.port, BASTION_A.host);
      for (const socket of [client, upstream]) {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => undefined);
      }
      client.pipe(upstream).pipe(client);
      client.on('close', () => upstream.destroy());
      upstream.on('close', () => client.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const proxyPort = (proxy.address() as AddressInfo).port;
    try {
      const credentials = testCredentials();
      const keyFile = await sshKeyFile();
      await pick('key', [keyFile]);
      const target = PRIVATE_DATABASES.find((database) => database.service === 'pg-private');
      if (!target) throw new Error('pg-private is missing.');
      await saveConnection(
        core,
        draft('postgres', {
          name: 'flaky-network',
          host: target.host,
          port: target.port,
          user: 'postgres',
          database: 'postgres',
          ssh: {
            hops: [
              {
                alias: null,
                host: '127.0.0.1',
                port: proxyPort,
                user: credentials.sshUser,
                auth: 'key',
                keyFile,
              },
              {
                alias: null,
                host: BASTION_B.host,
                port: BASTION_B.port,
                user: credentials.sshUser,
                auth: 'key',
                keyFile,
              },
            ],
          },
          secrets: { dbPassword: credentials.pgPassword },
          secretPolicy: { dbPassword: 'store' },
        }),
      );
      await reloadApp(page);
      await connectAccepting(page, 'flaky-network', 'acceptAndSave');
      const { shell } = pagesFor(page);
      const editor = await newQuery(page);
      await editor.type('SELECT 41 + 1 AS answer');
      await editor.run();
      await expect.poll(() => shell.resultGrid().cellText(0, 'answer'), { timeout: 20_000 }).toBe('42');

      // The network drops.
      expect(sockets.size).toBeGreaterThan(0);
      for (const socket of sockets) socket.destroy();

      // The next run works again once the tunnel is back, with nothing for the user to do.
      await expect
        .poll(
          async () => {
            await editor.run();
            return shell
              .resultGrid()
              .cellText(0, 'answer')
              .catch(() => '');
          },
          { timeout: 60_000, intervals: [2_000] },
        )
        .toBe('42');
      expect(sockets.size).toBeGreaterThan(0);
    } finally {
      proxy.close();
      for (const socket of sockets) socket.destroy();
    }
  },
);

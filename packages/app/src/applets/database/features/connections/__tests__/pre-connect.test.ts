import type { PreConnectCommand } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  openMore,
  settle,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';
import { inert, off } from '#app/shell/__tests__/tooltip';

// Database 1.x §7.1 (CONN-12): the pre-connect command's fields, their inline checks, the password they provide and
// Paste a command line.

/** The form loads lazily, slowly while every test file transforms in parallel. */
const FORM_LOADS_MS = 10_000;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const input = (id: string): HTMLInputElement => {
  const el = byTestId(id);
  if (!el) throw new Error(`No ${id}`);
  return el as HTMLInputElement;
};

const AWS: PreConnectCommand = {
  command: 'aws',
  args: ['rds', 'generate-db-auth-token'],
  env: { AWS_PROFILE: 'dev' },
  cwd: null,
  output: 'password',
  timeoutSeconds: 30,
};

async function newPostgres(): Promise<void> {
  await click('connections.welcome.new');
  await waitFor('connections.form.body', FORM_LOADS_MS);
  await type(input('connections.form.name'), 'iam');
  await type(input('connections.form.field.host'), 'db.example.com');
  await type(input('connections.form.field.user'), 'app');
}

/** Expands the Startup section and turns the command on. */
async function enable(): Promise<void> {
  await openMore();
  await click('connections.form.startup.toggle');
  await click('connections.form.preConnect.enabled');
  await waitFor('connections.form.preConnect.command');
}

async function editShop(testApp: TestApp, preConnect: PreConnectCommand | null): Promise<void> {
  const stored = testApp.mock.state.connections.get(CONNECTION_IDS.stagingShop);
  if (!stored) throw new Error('No staging-shop');
  stored.preConnect = preConnect;
  useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.stagingShop });
  await waitFor('connections.form.body', FORM_LOADS_MS);
  await settle();
}

const error = (field: string): string =>
  byTestId(`connections.form.error.${field}`)?.textContent?.trim() ?? '';
const args = (): string[] =>
  [...document.querySelectorAll<HTMLInputElement>('[data-testid^="connections.form.preConnect.args."]')]
    .filter((el) => /\.args\.\d+$/.test(el.dataset['testid'] ?? ''))
    .map((el) => el.value);

describe('the pre-connect command', () => {
  it('starts as a command whose output is the password, which disables the password field', async () => {
    app = await mountConnections();
    await newPostgres();
    await enable();
    expect(input('connections.form.preConnect.timeout').value).toBe('30');
    expect(byTestId('connections.form.preConnect.output.password')?.getAttribute('aria-checked')).toBe(
      'true',
    );
    const password = input('connections.form.secret.dbPassword');
    expect(password.disabled).toBe(true);
    expect(password.placeholder).toBe('Provided by the pre-connect command');

    await click('connections.form.preConnect.output.credentials');
    expect(input('connections.form.secret.dbPassword').disabled).toBe(true);
    await click('connections.form.preConnect.output.none');
    expect(input('connections.form.secret.dbPassword').disabled).toBe(false);
  });

  it('keeps a stored password while the command provides one', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await editShop(app, AWS);
    expect(input('connections.form.secret.dbPassword').disabled).toBe(true);
    await type(input('connections.form.name'), 'staging');
    await click('connections.form.save');
    const saved = requests.find((r) => r.method === 'connections.save')?.params as {
      draft: { secrets?: unknown };
    };
    expect(saved.draft.secrets).toBeUndefined();
    expect(app.mock.state.connections.get(CONNECTION_IDS.stagingShop)?.storedSecrets).toEqual(['dbPassword']);
  });

  it('drops a pending change to the password once the command provides it', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await editShop(app, null);
    await click('connections.form.secret.dbPassword.clear');
    expect(input('connections.form.secret.dbPassword').placeholder).toBe('Will be deleted when you save');
    await enable();
    expect(input('connections.form.secret.dbPassword').placeholder).toBe(
      'Provided by the pre-connect command',
    );
    await type(input('connections.form.preConnect.command'), 'aws');
    await click('connections.form.save');
    const saved = requests.find((r) => r.method === 'connections.save')?.params as {
      draft: { secrets?: Record<string, unknown> };
    };
    expect(saved.draft.secrets ?? {}).not.toHaveProperty('dbPassword');
    expect(app.mock.state.connections.get(CONNECTION_IDS.stagingShop)?.storedSecrets).toEqual(['dbPassword']);

    // A typed password goes the same way.
    await editShop(app, null);
    await type(input('connections.form.secret.dbPassword'), 'typed-pw');
    await enable();
    await type(input('connections.form.preConnect.command'), 'aws');
    await click('connections.form.preConnect.output.none');
    expect(input('connections.form.secret.dbPassword').placeholder).toBe('Saved — type to replace');
    await click('connections.form.preConnect.output.password');
    await click('connections.form.save');
    const again = requests.filter((r) => r.method === 'connections.save').at(-1)?.params as {
      draft: { secrets?: Record<string, unknown> };
    };
    expect(again.draft.secrets ?? {}).not.toHaveProperty('dbPassword');
  });

  it('offers only "Not at all" for SQLite, and switching to SQLite forces it', async () => {
    app = await mountConnections();
    await newPostgres();
    await enable();
    await click('connections.form.engine.sqlite');
    expect(byTestId('connections.form.preConnect.output.password')).toBeNull();
    expect(byTestId('connections.form.preConnect.output.credentials')).toBeNull();
    expect(byTestId('connections.form.preConnect.output.none')?.getAttribute('aria-checked')).toBe('true');
  });

  it('checks the command, the timeout and the folder inline', async () => {
    app = await mountConnections();
    await newPostgres();
    await enable();
    expect(off('connections.form.save')).toBe(true);
    for (const [command, message] of [
      ['', 'Required'],
      ['bin/aws', 'Enter a program name or a full path'],
      [
        'C:\\tools\\login.cmd',
        "Batch files can't run without a shell; point Command at the program it starts",
      ],
      ['login.BAT', "Batch files can't run without a shell; point Command at the program it starts"],
    ] as const) {
      await type(input('connections.form.preConnect.command'), command);
      expect(error('preConnect.command')).toBe(message);
    }
    for (const command of [
      'aws',
      '/opt/homebrew/bin/aws',
      'C:\\Program Files\\Amazon\\aws.exe',
      'D:/bin/op.exe',
    ]) {
      await type(input('connections.form.preConnect.command'), command);
      expect(error('preConnect.command')).toBe('');
    }
    expect(off('connections.form.save')).toBe(false);

    for (const timeout of ['0', '301', '2.5', '']) {
      await type(input('connections.form.preConnect.timeout'), timeout);
      expect(error('preConnect.timeoutSeconds')).toBe('Enter a number of seconds between 1 and 300');
    }
    await type(input('connections.form.preConnect.timeout'), '300');
    expect(error('preConnect.timeoutSeconds')).toBe('');

    await type(input('connections.form.preConnect.cwd'), 'work');
    expect(error('preConnect.cwd')).toBe('Enter a full path');
    await type(input('connections.form.preConnect.cwd'), '/Users/me/work');
    expect(error('preConnect.cwd')).toBe('');
  });

  it('refuses malformed and secret-looking variable names', async () => {
    app = await mountConnections();
    await newPostgres();
    await enable();
    await type(input('connections.form.preConnect.command'), 'aws');
    await click('connections.form.preConnect.env.add');
    for (const [name, message] of [
      ['9LIVES', 'Use letters, digits and underscores'],
      ['MY-VAR', 'Use letters, digits and underscores'],
      ['DB_PASSWORD', 'Not stored encrypted: let the tool sign in itself'],
      ['VAULT_TOKEN', 'Not stored encrypted: let the tool sign in itself'],
      ['SUITE_DB_HOST', "Reserved for the connection's own values"],
      ['suite_db_password', "Reserved for the connection's own values"],
      ['AWS_PROFILE', ''],
    ] as const) {
      await type(input('connections.form.preConnect.env.0.name'), name);
      expect(error('preConnect.env.0')).toBe(message);
    }
    await type(input('connections.form.preConnect.env.0.value'), 'dev');
    await click('connections.form.preConnect.env.add');
    await type(input('connections.form.preConnect.env.1.name'), 'AWS_PROFILE');
    expect(error('preConnect.env.1')).toBe('This name is already used');
    await click('connections.form.preConnect.env.1.remove');
    expect(byTestId('connections.form.preConnect.env.1.name')).toBeNull();

    const requests = watchRequests(app);
    await click('connections.form.save');
    const saved = requests.find((r) => r.method === 'connections.save')?.params as {
      draft: { preConnect: PreConnectCommand };
    };
    expect(saved.draft.preConnect).toEqual({
      command: 'aws',
      args: [],
      env: { AWS_PROFILE: 'dev' },
      cwd: null,
      output: 'password',
      timeoutSeconds: 30,
    });
  });

  it('edits arguments one per input', async () => {
    app = await mountConnections();
    await newPostgres();
    await enable();
    await click('connections.form.preConnect.args.add');
    await type(input('connections.form.preConnect.args.0'), 'rds');
    await click('connections.form.preConnect.args.add');
    await type(input('connections.form.preConnect.args.1'), '--hostname');
    await click('connections.form.preConnect.args.add');
    await type(input('connections.form.preConnect.args.2'), '{host}');
    expect(args()).toEqual(['rds', '--hostname', '{host}']);
    await click('connections.form.preConnect.args.1.remove');
    expect(args()).toEqual(['rds', '{host}']);
  });

  it('fills the command and arguments from a pasted command line, and changes nothing on a broken one', async () => {
    app = await mountConnections();
    await newPostgres();
    await enable();
    await click('connections.form.preConnect.args.paste');
    await type(
      await waitFor('shell.dialog.input'),
      `aws rds generate-db-auth-token --hostname {host} --region 'eu west'`,
    );
    await click('shell.dialog.confirm');
    await settle();
    expect(input('connections.form.preConnect.command').value).toBe('aws');
    expect(args()).toEqual(['rds', 'generate-db-auth-token', '--hostname', '{host}', '--region', 'eu west']);

    await click('connections.form.preConnect.args.paste');
    await type(await waitFor('shell.dialog.input'), `op read 'op://vault/item`);
    await click('shell.dialog.confirm');
    await settle();
    expect(byTestId('connections.form.preConnect.args.pasteError')?.textContent).toContain(
      "A quote isn't closed",
    );
    expect(input('connections.form.preConnect.command').value).toBe('aws');
    expect(args()).toHaveLength(6);
  });

  it('says why Add argument and Add variable are disabled at their limits, and drops it below them', async () => {
    app = await mountConnections();
    await newPostgres();
    await enable();
    const reason = (id: string): string | null => byTestId(id)?.textContent?.trim() ?? null;
    const argsReason = 'connections.form.preConnect.args.add.reason';
    const envReason = 'connections.form.preConnect.env.add.reason';
    expect(reason(argsReason)).toBeNull();
    await click('connections.form.preConnect.args.paste');
    const many = Array.from({ length: 64 }, (_, n) => `a${n}`).join(' ');
    await type(await waitFor('shell.dialog.input'), `aws ${many}`);
    await click('shell.dialog.confirm');
    await settle();
    expect(args()).toHaveLength(64);
    expect(inert('connections.form.preConnect.args.add')).toBe(true);
    expect(reason(argsReason)).toBe('A command can take at most 64 arguments');
    await click('connections.form.preConnect.args.0.remove');
    expect(reason(argsReason)).toBeNull();

    expect(reason(envReason)).toBeNull();
    for (let n = 0; n < 32; n++) await click('connections.form.preConnect.env.add');
    expect(inert('connections.form.preConnect.env.add')).toBe(true);
    expect(reason(envReason)).toBe('A command can take at most 32 variables');
    await click('connections.form.preConnect.env.0.remove');
    expect(reason(envReason)).toBeNull();
  });

  it('chooses the program and the folder through the platform dialogs', async () => {
    app = await mountConnections();
    const openFile = vi.spyOn(app.shell.platform, 'openFile').mockResolvedValue(['/usr/local/bin/vault']);
    const openDirectory = vi.spyOn(app.shell.platform, 'openDirectory').mockResolvedValue('/Users/me/work');
    await newPostgres();
    await enable();
    await click('connections.form.preConnect.choose');
    await click('connections.form.preConnect.cwd.choose');
    expect(openFile).toHaveBeenCalled();
    expect(openDirectory).toHaveBeenCalled();
    // A command and its folder are settings the core runs, not files it reads or writes: no grant (ROB-99).
    expect(openFile.mock.calls[0]?.[0]).not.toHaveProperty('grant');
    expect(openDirectory.mock.calls[0]?.[0]).not.toHaveProperty('grant');
    expect(input('connections.form.preConnect.command').value).toBe('/usr/local/bin/vault');
    expect(input('connections.form.preConnect.cwd').value).toBe('/Users/me/work');
  });

  it('sends preConnect: null when switched off', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await editShop(app, AWS);
    await openMore();
    await click('connections.form.startup.toggle');
    await click('connections.form.preConnect.enabled');
    expect(byTestId('connections.form.preConnect.command')).toBeNull();
    await click('connections.form.save');
    const saved = requests.find((r) => r.method === 'connections.save')?.params as {
      draft: { preConnect: unknown };
    };
    expect(saved.draft.preConnect).toBeNull();
  });

  it('shows Test connection’s pre-connect step with the program it found, and the startup step', async () => {
    app = await mountConnections();
    const stored = app.mock.state.connections.get(CONNECTION_IDS.stagingShop);
    if (stored) stored.startupSql = 'SET NAMES utf8mb4';
    await editShop(app, AWS);
    await click('connections.form.test');
    await waitFor('connections.test.result');
    await settle(100);
    const steps = [...document.querySelectorAll('[data-testid^="connections.test.step."]')].map(
      (el) => el.textContent ?? '',
    );
    expect(steps[0]).toContain('Pre-connect command');
    expect(steps[0]).toContain('/usr/local/bin/aws');
    const startup = steps.find((s) => s.includes('Startup SQL'));
    expect(startup).toContain('1 statement');
  });
});

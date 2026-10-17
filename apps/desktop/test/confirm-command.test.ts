import type { MainMethods } from '@suite/contracts';
import { createMainClient, createMemoryPair } from '@suite/rpc';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { createCommandConfirmer, type MessageBoxLike } from '../src/main/confirm-command';
import { serveMainRpc } from '../src/main/main-rpc';
import { createSecretService } from '../src/main/secrets';
import { t } from '../src/main/strings';

// Database 1.x amendment 2: main's native dialog approves a new or changed pre-connect command before its first run.
// It shows exactly what runs, as plain text, with Cancel as the default; only Run approves.

type Params = MainMethods['main.confirmCommand']['params'];

const params = (patch: Partial<Params> = {}): Params => ({
  windowId: 'w1',
  connectionName: 'shop-prod',
  destination: 'app@db.example.com:5432/shop',
  program: '/opt/homebrew/bin/aws',
  args: ['rds', 'generate-db-auth-token', '--hostname', 'db.example.com', '--port', '5432'],
  env: { AWS_PROFILE: 'prod', AWS_REGION: 'eu-west-1' },
  cwd: '/Users/ada',
  ...patch,
});

const WINDOW = { id: 'the-window' } as unknown as BrowserWindow;

function setup(response = 1) {
  const shown: { parent: BrowserWindow | null; options: MessageBoxOptions }[] = [];
  const show = vi.fn((parent: BrowserWindow | null, options: MessageBoxOptions) => {
    shown.push({ parent, options });
    return Promise.resolve({ response });
  });
  const windowById = vi.fn((id: string) => (id === 'w1' ? WINDOW : null));
  const confirm = createCommandConfirmer({ windowById, box: { show } });
  const ask = (patch: Partial<Params> = {}, signal = new AbortController().signal) =>
    confirm(params(patch), signal);
  return { ask, show, shown, windowById, options: () => shown[0]?.options };
}

const lines = (text: string | undefined): string[] => (text ?? '').split('\n');

describe('createCommandConfirmer', () => {
  it('shows a warning with Run and Cancel, Cancel the default and the Esc answer, no command links', async () => {
    const s = setup();
    const signal = new AbortController().signal;
    await s.ask({}, signal);
    expect(s.show).toHaveBeenCalledTimes(1);
    expect(s.options()).toMatchObject({
      type: 'warning',
      noLink: true,
      buttons: [t('preConnect.run'), t('preConnect.cancel')],
      defaultId: 1,
      cancelId: 1,
      signal,
    });
  });

  it('names the connection and its destination, and never the brand placeholder', async () => {
    const s = setup();
    await s.ask();
    const options = s.options();
    expect(options?.message).toContain('shop-prod');
    expect(options?.message).toContain('app@db.example.com:5432/shop');
    for (const text of [options?.title, options?.message, options?.detail, ...(options?.buttons ?? [])])
      expect(text).not.toMatch(/\{\w+\}/);
  });

  it('lists the program, then each argument on its own line, the folder and the variables as NAME=value', async () => {
    const s = setup();
    await s.ask();
    const detail = lines(s.options()?.detail);
    const program = detail.indexOf(t('preConnect.program'));
    const args = detail.indexOf(t('preConnect.arguments'));
    const folder = detail.indexOf(t('preConnect.folder'));
    const variables = detail.indexOf(t('preConnect.variables'));
    expect(program).toBeGreaterThan(-1);
    expect(detail[program + 1]).toBe('/opt/homebrew/bin/aws');
    expect(args).toBeGreaterThan(program);
    expect(detail.slice(args + 1, args + 7)).toEqual(params().args);
    expect(folder).toBeGreaterThan(args);
    expect(detail[folder + 1]).toBe('/Users/ada');
    expect(variables).toBeGreaterThan(folder);
    expect(detail.slice(variables + 1, variables + 3)).toEqual(['AWS_PROFILE=prod', 'AWS_REGION=eu-west-1']);
  });

  it('shows an empty argument visibly, and leaves out the sections with nothing in them', async () => {
    const s = setup();
    await s.ask({ args: ['--profile', ''], env: {} });
    const detail = lines(s.options()?.detail);
    const args = detail.indexOf(t('preConnect.arguments'));
    expect(detail.slice(args + 1, args + 3)).toEqual(['--profile', t('preConnect.empty')]);
    expect(detail).not.toContain(t('preConnect.variables'));
    const bare = setup();
    await bare.ask({ args: [], env: {} });
    expect(lines(bare.options()?.detail)).not.toContain(t('preConnect.arguments'));
  });

  it('escapes control, bidi and other invisible characters so a crafted value can’t disguise what runs', async () => {
    const s = setup();
    await s.ask({
      connectionName: 'prod\nProgram: /usr/bin/true',
      program: '/tmp/\u202Eexe.sh',
      args: [
        'safe\u0000',
        'a\u2066b\u2069',
        '\u200Bzero',
        'line\u2028break',
        'tab\there',
        '\u0085next',
        'bom\uFEFF',
      ],
      env: { 'NAME\u202D': 'value\r\nFAKE=1' },
      cwd: '/Users/ada/\u061Cdir',
    });
    const options = s.options();
    const detail = options?.detail ?? '';
    expect(options?.message).toContain('prod\\u{000A}Program: /usr/bin/true');
    expect(detail).toContain('/tmp/\\u{202E}exe.sh');
    for (const shown of [
      'safe\\u{0000}',
      'a\\u{2066}b\\u{2069}',
      '\\u{200B}zero',
      'line\\u{2028}break',
      'tab\\u{0009}here',
      '\\u{0085}next',
      'bom\\u{FEFF}',
      'NAME\\u{202D}=value\\u{000D}\\u{000A}FAKE=1',
      '/Users/ada/\\u{061C}dir',
    ])
      expect(lines(detail)).toContain(shown);
    // Nothing hidden is left: no control character but the detail's own line breaks, no bidi or zero-width one.
    // eslint-disable-next-line no-control-regex -- control characters are exactly what must not be there
    const hidden = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/u;
    expect(`${options?.message ?? ''}${detail}`).not.toMatch(hidden);
  });

  it('confirms only when the user chose Run', async () => {
    expect(await setup(0).ask()).toEqual({ confirmed: true });
    expect(await setup(1).ask()).toEqual({ confirmed: false });
    expect(await setup(2).ask()).toEqual({ confirmed: false });
    expect(await setup(-1).ask()).toEqual({ confirmed: false });
  });

  it('answers not confirmed without showing anything when the core already cancelled', async () => {
    const s = setup(0);
    expect(await s.ask({}, AbortSignal.abort())).toEqual({ confirmed: false });
    expect(s.show).not.toHaveBeenCalled();
  });

  it('answers not confirmed when the core cancels while the box is open, whatever it returns', async () => {
    const controller = new AbortController();
    const box: MessageBoxLike = {
      show: (_parent, options) =>
        new Promise((resolve) => options.signal?.addEventListener('abort', () => resolve({ response: 0 }))),
    };
    const confirm = createCommandConfirmer({ windowById: () => WINDOW, box });
    const answer = confirm(params(), controller.signal);
    controller.abort();
    expect(await answer).toEqual({ confirmed: false });
  });

  it('parents the box on the asking window, looked up by id; app-modal for no id or an unknown window', async () => {
    const s = setup();
    await s.ask();
    expect(s.windowById).toHaveBeenCalledWith('w1');
    expect(s.shown[0]?.parent).toBe(WINDOW);
    await s.ask({ windowId: 'closed-window' });
    expect(s.shown[1]?.parent).toBeNull();
    s.windowById.mockClear();
    await s.ask({ windowId: null });
    expect(s.windowById).not.toHaveBeenCalled();
    expect(s.shown[2]?.parent).toBeNull();
  });
});

describe('serveMainRpc: main.confirmCommand', () => {
  const secrets = createSecretService(
    { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' } as never,
    'linux',
  );

  it('answers the core, and closes the box when the core cancels the call', async () => {
    const opened: AbortSignal[] = [];
    const box: MessageBoxLike = {
      show(_parent, options) {
        const { signal } = options;
        if (signal) opened.push(signal);
        // As Electron does on abort: the box closes as if cancelled.
        return new Promise((resolve) => signal?.addEventListener('abort', () => resolve({ response: 1 })));
      },
    };
    const [coreSide, mainSide] = createMemoryPair();
    const stop = serveMainRpc(
      mainSide,
      secrets,
      { ledger: () => [] },
      createCommandConfirmer({ windowById: () => null, box }),
    );
    const main = createMainClient(coreSide);
    const controller = new AbortController();
    const call = main.main.confirmCommand(params(), { signal: controller.signal });
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    controller.abort();
    await expect(call).rejects.toMatchObject({ code: 'CANCELLED' });
    await vi.waitFor(() => expect(opened[0]?.aborted).toBe(true));
    main.close();
    stop();
  });

  it('answers what the user chose', async () => {
    const box: MessageBoxLike = { show: () => Promise.resolve({ response: 0 }) };
    const [coreSide, mainSide] = createMemoryPair();
    const stop = serveMainRpc(
      mainSide,
      secrets,
      { ledger: () => [] },
      createCommandConfirmer({ windowById: () => null, box }),
    );
    const main = createMainClient(coreSide);
    expect(await main.main.confirmCommand(params())).toEqual({ confirmed: true });
    main.close();
    stop();
  });

  it('answers UNSUPPORTED without a confirmer, so nothing is approved', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    const stop = serveMainRpc(mainSide, secrets, { ledger: () => [] });
    const main = createMainClient(coreSide);
    await expect(main.main.confirmCommand(params())).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    main.close();
    stop();
  });
});

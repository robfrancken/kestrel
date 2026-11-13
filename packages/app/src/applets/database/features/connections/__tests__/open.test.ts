import { suiteError } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watch } from 'vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  overrideCore,
  settle,
  waitFor,
  watchCalls,
  type TestApp,
} from './helpers';

// WP 1.11 scope item 4 and acceptance criterion 5: opening in this window or a new one, progress, errors.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  document.documentElement.removeAttribute('style');
});

const { localSqlite, stagingShop } = CONNECTION_IDS;

async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

describe('connections.open', () => {
  it('opens in this window, showing progress, then switches the workspace', async () => {
    app = await mountConnections();
    const done = app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    const progress = await waitFor('connections.opening');
    expect(progress.textContent).toContain('staging-shop');
    await done;
    await settle();
    expect(app.shell.workspace.activeConnectionId).toBe(stagingShop);
    expect(useConnectionsStore().states[stagingShop]?.state).toBe('ready');
    expect(useConnectionsStore().infos[stagingShop]?.engine).toBe('mysql');
    expect(byTestId('connections.opening')).toBeNull();
  });

  it('shows the state the core reports while it connects', async () => {
    app = await mountConnections();
    const ui = useConnectionsUiStore();
    const seen: string[] = [];
    const stop = watch(
      () => ui.opening?.state,
      (state) => {
        if (state) seen.push(byTestId('connections.opening.state')?.textContent ?? state);
      },
      { flush: 'post' },
    );
    await app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    stop();
    expect(seen.some((text) => text.includes('Connecting'))).toBe(true);
  });

  it('opens in a new window through the platform', async () => {
    app = await mountConnections();
    const newWindow = vi.spyOn(app.shell.platform, 'newWindow').mockImplementation(() => undefined);
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite, newWindow: true });
    expect(newWindow).toHaveBeenCalledWith({ connectionId: localSqlite });
    expect(app.shell.workspace.activeConnectionId).toBeNull();
  });

  it('shows an error with retry and edit', async () => {
    app = await mountConnections();
    const restore = overrideCore(app, {
      'connections.open': () => {
        throw suiteError('AUTH_FAILED', 'password authentication failed for user "shop_app"', {
          hint: 'Check the user name and password.',
        });
      },
    });
    await app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    await waitFor('connections.opening.error');
    expect(byTestId('connections.opening.error')?.textContent).toContain('password authentication failed');
    expect(app.shell.workspace.activeConnectionId).toBeNull();

    restore();
    await click('connections.opening.retry');
    await until(() => app?.shell.workspace.activeConnectionId === stagingShop);
    expect(byTestId('connections.opening')).toBeNull();
  });

  it('edits the connection from the error', async () => {
    app = await mountConnections();
    overrideCore(app, {
      'connections.open': () => {
        throw suiteError('CONNECTION_REFUSED', 'connect ECONNREFUSED');
      },
    });
    await app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    await click('connections.opening.edit');
    expect(useConnectionsUiStore().form).toMatchObject({ connectionId: stagingShop });
    expect(byTestId('connections.opening')).toBeNull();
  });
});

describe('a changed host key (Review Focus 2)', () => {
  it('explains how to remove the old key and links to the known-hosts manager', async () => {
    app = await mountConnections();
    overrideCore(app, {
      'connections.open': () => {
        throw suiteError('SSH_HOST_KEY_MISMATCH', 'The host key for bastion.eu.example.com has changed');
      },
    });
    await app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    expect((await waitFor('connections.opening.hint')).textContent).toContain('remove the old key');
    expect(byTestId('connections.opening.acceptKey')).toBeNull();
    await click('connections.opening.manageKnownHosts');
    expect(useConnectionsUiStore().knownHosts).toBe(true);
  });
});

describe('environment and color (criterion 5)', () => {
  it('shows the chosen environment in the list and the color as the window accent after opening', async () => {
    app = await mountConnections();
    Object.assign(app.mock.state.connection(localSqlite), { environment: 'staging', color: '#7c3aed' });
    await useConnectionsStore().refresh(app.shell.core.client);
    await settle();
    const row = byTestId(`connections.tree.row.${localSqlite}`);
    // The dot's colour is checked in the browser flow: happy-dom keeps a var() background once set.
    expect(row?.textContent).toContain('Staging');
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite });
    await settle();
    expect(document.documentElement.style.getPropertyValue('--accent-window')).toBe('#7c3aed');
  });
});

// Database 1.x §7.1 (CONN-12): the pre-connect state, Cancel, and a command the user declined to run. The mock's
// command `wait` runs until its timeout and `decline` is declined at the confirmation.
describe('a connection with a pre-connect command', () => {
  const withCommand = (testApp: TestApp, command: string): void => {
    testApp.mock.state.connection(stagingShop).preConnect = {
      command,
      args: [],
      env: {},
      cwd: null,
      output: 'none',
      timeoutSeconds: 30,
    };
  };

  it('shows the command running, and Cancel lets go of the connection in the core', async () => {
    app = await mountConnections();
    withCommand(app, 'wait');
    const calls = watchCalls(app);
    const done = app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    await until(
      () =>
        byTestId('connections.opening.state')?.textContent?.includes('Running the pre-connect command…') ===
        true,
    );
    await click('connections.opening.cancel');
    await done;
    await settle(50);
    expect(calls).toContain('connections.close');
    expect(byTestId('connections.opening')).toBeNull();
    expect(byTestId('connections.opening.error')).toBeNull();
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    expect(app.mock.state.open.has(stagingShop)).toBe(false);
  });

  // A double-click on a connection's name: its first click opens the connection, and its second lands outside the
  // dialog that just showed. That press isn't a request to cancel; a press outside later still is.
  it('ignores the outside press of the double-click that opened it, and cancels on a later one', async () => {
    app = await mountConnections();
    withCommand(app, 'wait');
    const calls = watchCalls(app);
    const pressOutside = async (): Promise<void> => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
      await settle(20);
    };
    await click(`connections.tree.name.${stagingShop}`);
    await waitFor('connections.opening');
    await pressOutside();
    expect(byTestId('connections.opening')).not.toBeNull();
    expect(calls).not.toContain('connections.close');

    await settle(600);
    await pressOutside();
    await until(() => byTestId('connections.opening') === null);
    expect(calls).toContain('connections.close');
  });

  it('keeps a cancelled open closed even when the core had already opened it', async () => {
    app = await mountConnections();
    const testApp = app;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // The real open succeeds in the mock, but its answer reaches the window only after Cancel.
    overrideCore(testApp, {
      'connections.open': async (params) => {
        const info = await testApp.shell.core.client.connections.open(params as { id: string });
        await held;
        return info;
      },
    });
    const calls = watchCalls(testApp);
    const done = testApp.shell.commands.execute('connections.open', { connectionId: stagingShop });
    await until(() => testApp.mock.state.open.get(stagingShop)?.state === 'ready');
    await click('connections.opening.cancel');
    release();
    await done;
    await settle(100);
    expect(useConnectionsStore().infos[stagingShop]).toBeUndefined();
    expect(testApp.shell.workspace.activeConnectionId).toBeNull();
    expect(testApp.mock.state.open.has(stagingShop)).toBe(false);
    expect(calls.filter((m) => m === 'connections.open')).toHaveLength(1);
    expect(byTestId('connections.opening')).toBeNull();
  });

  it('a cancelled attempt that fails late leaves the next attempt’s progress alone', async () => {
    app = await mountConnections();
    const attempts: { reject(error: unknown): void }[] = [];
    overrideCore(app, {
      'connections.open': () => new Promise((_resolve, reject) => attempts.push({ reject })),
    });
    const first = app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    await click('connections.opening.cancel');
    expect(byTestId('connections.opening')).toBeNull();
    const second = app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    await waitFor('connections.opening.state');
    attempts[0]?.reject(suiteError('CANCELLED', 'The connection was closed while it was opening'));
    await first;
    await settle();
    expect(useConnectionsUiStore().opening).toMatchObject({ connectionId: stagingShop, error: null });
    expect(byTestId('connections.opening.error')).toBeNull();
    attempts[1]?.reject(suiteError('CONNECTION_REFUSED', 'connect ECONNREFUSED'));
    await second;
    expect((await waitFor('connections.opening.error')).textContent).toContain('ECONNREFUSED');
  });

  it('closes with a note, not an error, when the user declined to run the command', async () => {
    app = await mountConnections();
    withCommand(app, 'decline');
    const shown: { kind: string; title: string }[] = [];
    app.shell.toasts.show = (toast) => void shown.push(toast);
    await app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    await settle();
    expect(shown).toEqual([
      expect.objectContaining({ kind: 'info', title: "The pre-connect command wasn't run" }),
    ]);
    expect(byTestId('connections.opening')).toBeNull();
  });

  it('shows a failing command as an error', async () => {
    app = await mountConnections();
    withCommand(app, 'fail');
    await app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    expect((await waitFor('connections.opening.error')).textContent).toContain('fail failed (exit code 1)');
  });
});

// WP 5.19 PR 7 (plan §3.10, review of #522): the tunnel and sign-in states, and the tunnel's note (the core sends an
// old Session Manager plugin's warning there), kept while the next states replace it.
describe('a connection through a cloud tunnel with cloud sign-in', () => {
  it('shows the tunnel starting and the sign-in, and keeps the tunnel’s note', async () => {
    app = await mountConnections();
    const shop = app.mock.state.connection(stagingShop);
    shop.tunnel = {
      kind: 'awsSsm',
      target: 'i-0123456789abcdef0',
      remoteHost: 'shop.internal',
      remotePort: 3306,
      accessKeyId: null,
      profile: 'default',
      region: 'eu-west-1',
    };
    shop.auth = { kind: 'awsRdsIam', accessKeyId: null, profile: 'default', region: 'eu-west-1' };
    const ui = useConnectionsUiStore();
    const seen: { state: string; note: string | null }[] = [];
    const stop = watch(
      () => ui.opening?.state,
      (state) => {
        if (state)
          seen.push({
            state: byTestId('connections.opening.state')?.textContent ?? state,
            note: byTestId('connections.opening.tunnelNote')?.textContent ?? null,
          });
      },
      { flush: 'post' },
    );
    await app.shell.commands.execute('connections.open', { connectionId: stagingShop });
    stop();
    expect(seen.some((s) => s.state.includes('Starting the tunnel…'))).toBe(true);
    const signingIn = seen.find((s) => s.state.includes('Signing in…'));
    expect(signingIn?.note).toContain('i-0123456789abcdef0');
  });
});

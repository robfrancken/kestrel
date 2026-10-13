import { suiteError } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watch } from 'vue';

import { useConnectionsStore } from '../../../../../shell/stores/connections';
import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  overrideCore,
  settle,
  waitFor,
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
    expect(row?.textContent).toContain('Staging');
    // The dot's color is checked in the browser flow: happy-dom keeps a var() background once set.
    expect(row?.querySelector('[data-testid="shared.connectionColorDot"]')).not.toBeNull();
    await app.shell.commands.execute('connections.open', { connectionId: localSqlite });
    await settle();
    expect(document.documentElement.style.getPropertyValue('--accent-window')).toBe('#7c3aed');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IPC } from '../src/shared/handshake';

// The window channels with Electron stood in (hunt 5 F11, F12): a page's close goes to the close guard as its answer,
// never straight to the window, and a page that listens for commands says so.

const electron = vi.hoisted(() => ({
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) =>
      electron.listeners.set(channel, listener),
    handle: () => undefined,
  },
  app: { getAppMetrics: () => [] },
}));

const { registerWindowIpc } = await import('../src/main/ipc');

const close = vi.fn();
const answered = vi.fn();
const commandsReady = vi.fn();
const page = { id: 'page' };

beforeEach(() => {
  electron.listeners.clear();
  close.mockReset();
  answered.mockReset();
  commandsReady.mockReset();
  registerWindowIpc({
    windowFor: (contents) =>
      (contents as unknown) === page ? { id: 'w1', window: { close } as never } : null,
    newWindow: () => undefined,
    setBackground: () => undefined,
    isTestBuild: false,
    crashCore: () => undefined,
    closeAnswered: answered,
    commandsReady,
  });
});

const send = (channel: string, sender: unknown = page) => electron.listeners.get(channel)?.({ sender });

describe('window IPC', () => {
  it('hands a page’s close to the close guard as its answer', () => {
    send(IPC.closeWindow);
    expect(answered).toHaveBeenCalledWith('w1');
    expect(close).not.toHaveBeenCalled();
  });

  it('reports a page that listens for commands', () => {
    send(IPC.commandsReady);
    expect(commandsReady).toHaveBeenCalledWith('w1');
  });

  it('ignores both from anything but an app window', () => {
    send(IPC.closeWindow, { id: 'stranger' });
    send(IPC.commandsReady, { id: 'stranger' });
    expect(answered).not.toHaveBeenCalled();
    expect(commandsReady).not.toHaveBeenCalled();
  });
});

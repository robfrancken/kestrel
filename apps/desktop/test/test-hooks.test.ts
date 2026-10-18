import { describe, expect, it } from 'vitest';

import {
  focusTestWindow,
  raiseWindow,
  readWindowMode,
  showWindow,
  windowModeOptions,
  type WindowMode,
} from '../src/main/test-hooks';

/** A window that records what was called on it. */
function fakeWindow(state: { minimized?: boolean } = {}) {
  const calls: string[] = [];
  return {
    calls,
    show: () => void calls.push('show'),
    showInactive: () => void calls.push('showInactive'),
    focus: () => void calls.push('focus'),
    isMinimized: () => state.minimized ?? false,
    restore: () => void calls.push('restore'),
    maximize: () => void calls.push('maximize'),
    setFullScreen: (flag: boolean) => void calls.push(`setFullScreen(${flag})`),
    webContents: { focus: () => void calls.push('webContents.focus') },
  };
}

describe('readWindowMode', () => {
  it('is shown outside test builds, whatever SUITE_TEST_WINDOWS says', () => {
    expect(readWindowMode({})).toBe('shown');
    expect(readWindowMode({ SUITE_TEST_WINDOWS: 'hidden' })).toBe('shown');
    expect(readWindowMode({ SUITE_TEST: '0', SUITE_TEST_WINDOWS: 'inactive' })).toBe('shown');
  });

  it('is hidden by default in test builds', () => {
    expect(readWindowMode({ SUITE_TEST: '1' })).toBe('hidden');
    expect(readWindowMode({ SUITE_TEST: '1', SUITE_TEST_WINDOWS: '' })).toBe('hidden');
  });

  it('reads SUITE_TEST_WINDOWS in test builds', () => {
    for (const mode of ['hidden', 'inactive', 'shown'] as const)
      expect(readWindowMode({ SUITE_TEST: '1', SUITE_TEST_WINDOWS: mode })).toBe(mode);
  });

  it('hides the windows for an unknown value', () => {
    expect(readWindowMode({ SUITE_TEST: '1', SUITE_TEST_WINDOWS: 'show' })).toBe('hidden');
    expect(readWindowMode({ SUITE_TEST: '1', SUITE_TEST_WINDOWS: 'SHOWN' })).toBe('hidden');
  });
});

describe('windowModeOptions', () => {
  const options = { width: 800, show: true, webPreferences: { sandbox: true } };

  it('leaves the options alone when shown', () => {
    expect(windowModeOptions('shown', options)).toBe(options);
  });

  it.each<WindowMode>(['hidden', 'inactive'])(
    'starts a %s window hidden, painting without throttling',
    (mode) => {
      expect(windowModeOptions(mode, options)).toEqual({
        width: 800,
        show: false,
        paintWhenInitiallyHidden: true,
        webPreferences: { sandbox: true, backgroundThrottling: false },
      });
    },
  );
});

describe('showWindow', () => {
  it('shows and focuses a window when shown', () => {
    const window = fakeWindow();
    showWindow(window, 'shown');
    expect(window.calls).toEqual(['show']);
  });

  it('shows a window without focus when inactive', () => {
    const window = fakeWindow();
    showWindow(window, 'inactive');
    expect(window.calls).toEqual(['showInactive']);
  });

  it('never shows a window when hidden', () => {
    const window = fakeWindow();
    showWindow(window, 'hidden');
    expect(window.calls).toEqual([]);
  });

  it('restores the saved maximized and full-screen state before showing', () => {
    const window = fakeWindow();
    showWindow(window, 'shown', { maximized: true, fullScreen: true });
    expect(window.calls).toEqual(['maximize', 'setFullScreen(true)', 'show']);
    const inactive = fakeWindow();
    showWindow(inactive, 'inactive', { maximized: true, fullScreen: false });
    expect(inactive.calls).toEqual(['maximize', 'showInactive']);
  });

  it('neither maximizes nor goes full screen when hidden, since either would show the window', () => {
    const window = fakeWindow();
    showWindow(window, 'hidden', { maximized: true, fullScreen: true });
    expect(window.calls).toEqual([]);
  });
});

describe('raiseWindow', () => {
  it('restores, shows and focuses a window when shown', () => {
    const window = fakeWindow({ minimized: true });
    raiseWindow(window, 'shown');
    expect(window.calls).toEqual(['restore', 'show', 'focus']);
    const visible = fakeWindow();
    raiseWindow(visible, 'shown');
    expect(visible.calls).toEqual(['show', 'focus']);
  });

  it('only shows a window, without focus, when inactive', () => {
    const window = fakeWindow({ minimized: true });
    raiseWindow(window, 'inactive');
    expect(window.calls).toEqual(['showInactive']);
  });

  it('does nothing when hidden', () => {
    const window = fakeWindow({ minimized: true });
    raiseWindow(window, 'hidden');
    expect(window.calls).toEqual([]);
  });
});

describe('focusTestWindow', () => {
  it('focuses the window when shown', () => {
    const window = fakeWindow();
    focusTestWindow(window, 'shown');
    expect(window.calls).toEqual(['focus']);
  });

  it.each<WindowMode>(['hidden', 'inactive'])(
    'focuses only the page when %s, which neither shows the window nor activates the app',
    (mode) => {
      const window = fakeWindow();
      focusTestWindow(window, mode);
      expect(window.calls).toEqual(['webContents.focus']);
    },
  );
});

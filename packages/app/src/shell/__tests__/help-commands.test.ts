import { brand } from '@suite/brand';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineFeature } from '../types';
import { mountTestApp, type TestApp } from './harness';

// C2 gap 22 (APP-5): the Help menu's commands.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('help commands', () => {
  it('open the documentation and the issue tracker in the browser', async () => {
    app = await mountTestApp();
    const opened: string[] = [];
    vi.spyOn(app.shell.platform, 'openExternal').mockImplementation((url) => {
      opened.push(url);
      return Promise.resolve();
    });
    await app.shell.commands.execute('app.openDocs');
    await app.shell.commands.execute('app.reportIssue');
    expect(opened).toEqual([brand.website, `${brand.website}/issues/new`]);
  });

  it('says the documentation opens on GitHub when the website is a GitHub repository', async () => {
    app = await mountTestApp();
    expect(brand.website).toMatch(/^https:\/\/github\.com\//);
    expect(app.shell.registry.commands.get('app.openDocs')?.title).toBe('shell.command.openDocsOnGitHub');
  });

  it('shows the keyboard shortcuts in settings', async () => {
    const open = vi.fn();
    const settings = defineFeature({
      id: 'settings',
      commands: [{ id: 'settings.open', title: 'x', run: open }],
    });
    app = await mountTestApp({ features: [settings] });
    expect(app.shell.registry.commands.get('app.showShortcuts')?.when?.(app.shell.context.view)).toBe(true);
    await app.shell.commands.execute('app.showShortcuts');
    expect(open).toHaveBeenCalledWith({ section: 'keymap' }, expect.anything());
  });
});

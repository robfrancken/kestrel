import { afterEach, describe, expect, it } from 'vitest';

import { primaryButtons } from '#app/shared/components/__tests__/buttons';
import type { TestApp } from '#app/shell/__tests__/harness';
import { byTestId } from '#app/shell/__tests__/harness';
import { mountQuery, newTab, until, waitFor } from './helpers';

// D4: the query toolbar has exactly one primary (`default`-variant) action, Run, with its shortcut as a keycap.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('query toolbar', () => {
  it('has Run as its only default-variant button', async () => {
    app = await mountQuery();
    await newTab(app);
    const toolbar = await waitFor('query.toolbar');
    expect(primaryButtons(toolbar).map((b) => b.getAttribute('data-testid'))).toEqual(['query.toolbar.run']);
    expect(toolbar.querySelectorAll('button').length).toBeGreaterThan(1);
  });

  it('uses outline buttons for the labelled actions and a 44 px hairline row', async () => {
    app = await mountQuery();
    await newTab(app);
    const toolbar = await waitFor('query.toolbar');
    for (const id of ['explain', 'format', 'save']) {
      const button = toolbar.querySelector(`[data-testid="query.toolbar.${id}"]`);
      expect(button?.getAttribute('data-variant'), id).toBe('outline');
      expect(button?.textContent?.trim().length, id).toBeGreaterThan(0);
    }
    expect(toolbar.className).toContain('min-h-11');
    expect(toolbar.className).toContain('border-line');
  });

  it('says why Run or Cancel is disabled, and swaps the reasons while a run is going', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: '-- mock:delay=5000\nSELECT 1 AS a;' });
    await waitFor('query.toolbar');
    const reason = (id: string): string | null => byTestId(`query.toolbar.${id}.reason`)?.textContent ?? null;
    expect(reason('run')).toBeNull();
    expect(reason('cancel')).toBe('Nothing is running');
    expect(byTestId('query.toolbar.cancel')?.hasAttribute('disabled')).toBe(true);
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => reason('run') === 'Wait for the run to finish, or cancel it');
    expect(reason('explain')).toBe('Wait for the run to finish, or cancel it');
    expect(reason('cancel')).toBeNull();
    await app.shell.commands.execute('query.cancel', { tabId: tab.id });
    await until(() => reason('cancel') === 'Nothing is running');
    expect(reason('run')).toBeNull();
  });
});

import { afterEach, describe, expect, it } from 'vitest';

import { menuCommands, menuModel, modelMenu } from '#app/shell/__tests__/harness';
import { mountReview, settle, type TestApp } from './helpers';

// The native menu per applet (hunt 5, design question 3; docs/superpowers/coordinator/proposal-menus-per-applet.md):
// while {applet.review} is on screen, File and its own Pull request menu carry its items, and nothing of them shows
// elsewhere.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the native menu while {applet.review} is on screen', () => {
  it('has a Pull request menu, and Choose a repository… and Export evidence… in File', async () => {
    app = await mountReview();
    const model = menuModel(app);
    expect(modelMenu(model, 'app.query')?.label).toBe('Pull request');
    expect([...menuCommands(model, 'app.query').keys()]).toEqual([
      'review.refresh',
      'review.finish',
      'review.startOver',
      'review.openOnGitHub',
    ]);
    expect([...menuCommands(model, 'app.file').keys()]).toEqual(
      expect.arrayContaining(['review.chooseRepository', 'review.exportEvidence']),
    );
  });

  it('turns off Finish testing… and Export evidence… until a session has something to finish or export', async () => {
    app = await mountReview();
    const model = menuModel(app);
    expect(menuCommands(model, 'app.query').get('review.finish')?.enabled).toBe(false);
    expect(menuCommands(model, 'app.file').get('review.exportEvidence')?.enabled).toBe(false);
    expect(menuCommands(model, 'app.file').get('review.chooseRepository')?.enabled).toBe(true);
  });

  it('shows none of its items in another applet', async () => {
    app = await mountReview();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    const model = menuModel(app);
    const ids = model.menus.flatMap((menu) => [...menuCommands(model, menu.id).keys()]);
    expect(ids.filter((id) => id.startsWith('review.'))).toEqual([]);
    expect(modelMenu(model, 'app.query')?.label).toBe('Query');
  });
});

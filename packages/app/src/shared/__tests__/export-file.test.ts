import { describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { pickExportPath } from '../export-file';

// Where an export goes (WP 5.9's plans, WP 5.8's diagrams): the save dialog, which grants the core that one path, or
// in a browser, a prompt for the path.

type Ctx = Pick<FeatureContext, 'platform' | 'dialogs' | 'i18n'>;

function context(isElectron: boolean, saved: string | null, typed: string | null = null) {
  const saveFile = vi.fn(() => Promise.resolve(saved));
  const prompt = vi.fn(() => Promise.resolve(typed));
  const i18n = { t: (key: string) => (key === 'shell.dialog.export' ? 'Export' : key) };
  const ctx = { platform: { isElectron, saveFile }, dialogs: { prompt }, i18n } as unknown as Ctx;
  return { ctx, saveFile, prompt };
}

const options = { title: 'Export diagram', label: 'File path', name: 'app-diagram.svg', extension: 'svg' };

describe('pickExportPath', () => {
  it('asks the save dialog for a granted path with the format’s filter', async () => {
    const { ctx, saveFile, prompt } = context(true, '/Users/me/app-diagram.svg');
    expect(await pickExportPath(ctx, options)).toBe('/Users/me/app-diagram.svg');
    expect(saveFile).toHaveBeenCalledWith({
      title: 'Export diagram',
      defaultPath: 'app-diagram.svg',
      filters: [{ name: 'SVG', extensions: ['svg'] }],
      grant: true,
    });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('answers null when the save dialog is cancelled, without prompting', async () => {
    const { ctx, prompt } = context(true, null);
    expect(await pickExportPath(ctx, options)).toBeNull();
    expect(prompt).not.toHaveBeenCalled();
  });

  it('prompts for the path in a browser, starting from the given path or else the name', async () => {
    const { ctx, prompt } = context(false, null, '  /home/me/app-diagram.svg  ');
    expect(await pickExportPath(ctx, options)).toBe('/home/me/app-diagram.svg');
    expect(prompt).toHaveBeenCalledWith({
      title: 'Export diagram',
      label: 'File path',
      initial: 'app-diagram.svg',
      confirmLabel: 'Export',
    });
    const home = context(false, null, '/home/me/plan.json');
    await pickExportPath(home.ctx, { ...options, initial: '/home/me/app-diagram.svg' });
    expect(home.prompt).toHaveBeenCalledWith(
      expect.objectContaining({ initial: '/home/me/app-diagram.svg' }),
    );
  });

  it('answers null for a cancelled or blank prompt', async () => {
    expect(await pickExportPath(context(false, null, null).ctx, options)).toBeNull();
    expect(await pickExportPath(context(false, null, '   ').ctx, options)).toBeNull();
  });
});

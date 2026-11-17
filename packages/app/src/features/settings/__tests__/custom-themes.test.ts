import { ENV_TOKENS, UI_TOKENS, type PreloadApi } from '@suite/contracts';
import type { MockCore } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { primaryButtons } from '#app/shared/components/__tests__/buttons';
import type { MountedApp } from '#app/shell/mount';
import {
  byTestId,
  fakePreload,
  mountOnScenario,
  openSettings,
  resetDocument,
  settle,
  typeInto,
  waitFor,
} from './helpers';

// Theming design §5 (Settings UI): custom themes among the cards with a badge and their problems, Import VS Code
// theme… with its preview dialog, New from current…, Open themes folder and Delete theme…, on the mock core.

type App = MountedApp & { mock: MockCore };
let app: App | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
  document.body.innerHTML = '';
});

const card = (id: string) => byTestId(`settings.themes.card.${id}`);
const cardIds = (group: string): string[] =>
  [...(byTestId(`settings.themes.${group}`)?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])].map(
    (radio) => radio.dataset['testid']?.slice('settings.themes.card.'.length) ?? '',
  );
const labelOf = (id: string) => document.querySelector(`label[for="${card(id)?.id}"]`);

/** A preload whose file dialog answers `paths` and records what it was asked; records what the app reveals. */
function electron(paths: string[] | null = null): {
  preload: PreloadApi;
  revealed: string[];
  asked: unknown[];
} {
  const fake = fakePreload('darwin');
  const asked: unknown[] = [];
  fake.preload.dialogs.openFile = (opts) => {
    asked.push(opts);
    return Promise.resolve(paths);
  };
  return { preload: fake.preload, revealed: fake.revealed, asked };
}

async function openAppearance(
  scenario: 'default' | 'themes',
  preload: PreloadApi | null = null,
): Promise<App> {
  const mounted = await mountOnScenario(scenario, preload);
  await openSettings(mounted, 'appearance');
  await waitFor('settings.themes.light');
  return mounted;
}

async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !predicate(); i++) await settle(5);
  expect(predicate()).toBe(true);
}

const toasts = (mounted: App): string[] => {
  const shown: string[] = [];
  mounted.shell.toasts.show = (toast) => void shown.push(toast.title);
  return shown;
};

describe('custom theme cards', () => {
  it('show custom themes after the built-ins of their kind, with a badge', async () => {
    app = await openAppearance('themes');
    await until(() => card('custom:midnight') !== null);
    expect(cardIds('light')).toEqual([
      'graphite-light',
      'daylight',
      'paper',
      'hc-light',
      'solarized-light',
      'custom:low-contrast',
    ]);
    expect(cardIds('dark')).toEqual([
      'graphite',
      'indigo',
      'glacier',
      'plum',
      'hc-dark',
      'solarized-dark',
      'nord',
      'dracula',
      'custom:midnight',
    ]);
    expect(labelOf('custom:midnight')?.textContent).toContain('Midnight');
    expect(labelOf('custom:midnight')?.textContent).toContain('Custom');
    expect(labelOf('nord')?.textContent).not.toContain('Custom');
  });

  it('show a problem count that lists the problems, saying when a colour was replaced', async () => {
    app = await openAppearance('themes');
    await until(() => byTestId('settings.themes.card.custom:low-contrast.problems') !== null);
    expect(byTestId('settings.themes.card.custom:midnight.problems')).toBeNull();
    const count = byTestId('settings.themes.card.custom:low-contrast.problems');
    expect(Number(count?.textContent?.match(/\d+/)?.[0])).toBeGreaterThan(0);
    count?.click();
    const list = await waitFor('settings.themes.problems');
    expect(list.textContent).toContain('env.production');
    expect(list.textContent).toContain('replaced by the base theme');
    expect(list.textContent).toContain('tokens.foreground');
    // Each line leads with plain words, the theme file's keys after it in small type.
    const lines = [...list.querySelectorAll('li')];
    expect(lines[0]?.firstChild?.textContent?.trim()).toBe(
      'Body text on the background has a contrast of 2.16:1; text needs 4.5:1.',
    );
    expect(lines[0]?.querySelector('[data-testid="settings.themes.problems.keys"]')?.textContent).toBe(
      'tokens.foreground on tokens.background',
    );
    expect(list.textContent).toContain('Secondary text on soft surfaces has a contrast of');
    const production = lines.find((line) => line.textContent?.includes('env.production'));
    expect(production?.firstChild?.textContent?.trim()).toMatch(/^The Production colour must stay red/);
  });

  it('pick a custom theme like a built-in one', async () => {
    app = await openAppearance('themes');
    await until(() => card('custom:midnight') !== null);
    byTestId('settings.setting.appearance.theme.control.dark')?.click();
    await settle();
    card('custom:midnight')?.click();
    await until(() => document.documentElement.dataset['theme'] === 'custom:midnight');
    expect(app.mock.state.settings['appearance.darkTheme']).toBe('custom:midnight');
  });
});

describe('Delete theme…', () => {
  it('asks, then deletes the theme file and its card', async () => {
    app = await openAppearance('themes');
    await until(() => card('custom:midnight') !== null);
    expect(byTestId('settings.themes.card.custom:midnight.remove')?.textContent?.trim()).toBe(
      'Delete theme…',
    );
    byTestId('settings.themes.card.custom:midnight.remove')?.click();
    const confirm = await waitFor('shell.dialog.confirm');
    expect(confirm.textContent?.trim()).toBe('Delete theme');
    confirm.click();
    await until(() => card('custom:midnight') === null);
    expect(app.mock.state.customThemes.has('midnight')).toBe(false);
  });

  it('keeps the theme when the question is cancelled', async () => {
    app = await openAppearance('themes');
    await until(() => card('custom:midnight') !== null);
    byTestId('settings.themes.card.custom:midnight.remove')?.click();
    (await waitFor('shell.dialog.cancel')).click();
    await settle(20);
    expect(app.mock.state.customThemes.has('midnight')).toBe(true);
  });

  it('is offered only on custom cards', async () => {
    app = await openAppearance('themes');
    await until(() => card('custom:midnight') !== null);
    expect(byTestId('settings.themes.card.nord.remove')).toBeNull();
  });
});

describe('Import VS Code theme…', () => {
  it('previews the converted theme, saves it and picks it for its kind', async () => {
    const { preload, asked } = electron(['/Users/dev/Downloads/one-light.json']);
    app = await openAppearance('default', preload);
    byTestId('settings.themes.import')?.click();
    const name = (await waitFor('settings.themes.importDialog.name')) as HTMLInputElement;
    expect(name.value).toBe('One Light');
    // ROB-99: main grants the core the file the user picks.
    expect(asked).toEqual([expect.objectContaining({ grant: true })]);
    expect((byTestId('settings.themes.importDialog.fileName') as HTMLInputElement).value).toBe('one-light');
    expect(byTestId('settings.themes.importDialog.pick')).toBeNull();
    expect(byTestId('settings.themes.importDialog')?.textContent).toContain('One Light');
    const dialog = byTestId('settings.themes.importDialog');
    expect(primaryButtons(dialog)).toHaveLength(1);
    expect(byTestId('settings.themes.importDialog.save')?.getAttribute('data-variant')).toBe('default');
    // Cancel is the secondary button everywhere (UI-33, PatDialogs).
    expect(byTestId('settings.themes.importDialog.cancel')?.getAttribute('data-variant')).toBe('secondary');
    byTestId('settings.themes.importDialog.save')?.click();
    await until(() => byTestId('settings.themes.importDialog') === null);
    expect(app.mock.state.customThemes.get('one-light')?.name).toBe('One Light');
    expect(app.mock.state.settings['appearance.lightTheme']).toBe('custom:one-light');
  });

  it('saves under the name and file name typed in the dialog', async () => {
    const { preload } = electron(['/x/one-light.json']);
    app = await openAppearance('default', preload);
    byTestId('settings.themes.import')?.click();
    await typeInto(await waitFor('settings.themes.importDialog.name'), 'Morning');
    await typeInto(byTestId('settings.themes.importDialog.fileName'), 'morning');
    byTestId('settings.themes.importDialog.save')?.click();
    await until(() => app?.mock.state.customThemes.has('morning') === true);
    expect(app.mock.state.customThemes.get('morning')?.name).toBe('Morning');
  });

  it('lets the user pick among the themes of a .vsix', async () => {
    const { preload } = electron(['/x/two-themes.vsix']);
    app = await openAppearance('default', preload);
    byTestId('settings.themes.import')?.click();
    const pick = (await waitFor('settings.themes.importDialog.pick')) as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent?.trim())).toEqual(['One Dark', 'One Light']);
    expect((byTestId('settings.themes.importDialog.name') as HTMLInputElement).value).toBe('One Dark');
    await typeInto(pick, '1');
    await until(
      () => (byTestId('settings.themes.importDialog.name') as HTMLInputElement).value === 'One Light',
    );
  });

  it('saves nothing on Cancel', async () => {
    const { preload } = electron(['/x/one-light.json']);
    app = await openAppearance('default', preload);
    byTestId('settings.themes.import')?.click();
    (await waitFor('settings.themes.importDialog.cancel')).click();
    await until(() => byTestId('settings.themes.importDialog') === null);
    expect(app.mock.state.customThemes.size).toBe(0);
  });

  it('asks before replacing an existing file, and replaces it only when told to', async () => {
    const { preload } = electron(['/x/one-light.json']);
    app = await openAppearance('themes', preload);
    byTestId('settings.themes.import')?.click();
    await typeInto(await waitFor('settings.themes.importDialog.fileName'), 'midnight');
    byTestId('settings.themes.importDialog.save')?.click();
    const replace = await waitFor('settings.themes.importDialog.replace');
    expect(byTestId('settings.themes.importDialog')?.textContent).toContain('midnight.json');
    expect(app.mock.state.customThemes.get('midnight')?.name).toBe('Midnight');
    replace.click();
    await until(() => app?.mock.state.customThemes.get('midnight')?.name === 'One Light');
  });

  it('leaves an existing file as it was when replacing is cancelled', async () => {
    const { preload } = electron(['/x/one-light.json']);
    app = await openAppearance('themes', preload);
    const before = structuredClone(app.mock.state.customThemes.get('midnight'));
    byTestId('settings.themes.import')?.click();
    await typeInto(await waitFor('settings.themes.importDialog.fileName'), 'midnight');
    byTestId('settings.themes.importDialog.save')?.click();
    await waitFor('settings.themes.importDialog.replace');
    byTestId('settings.themes.importDialog.cancel')?.click();
    await until(() => byTestId('settings.themes.importDialog') === null);
    expect(app.mock.state.customThemes.get('midnight')).toEqual(before);
  });

  it('says why a file can not be imported', async () => {
    const { preload } = electron(['/x/bad.vsix']);
    app = await openAppearance('default', preload);
    const shown = toasts(app);
    byTestId('settings.themes.import')?.click();
    await until(() => shown.length > 0);
    expect(shown[0]).toMatch(/import/i);
    expect(byTestId('settings.themes.importDialog')).toBeNull();
  });

  it('does nothing when no file is chosen', async () => {
    const { preload } = electron(null);
    app = await openAppearance('default', preload);
    const shown = toasts(app);
    byTestId('settings.themes.import')?.click();
    await settle(30);
    expect(shown).toEqual([]);
    expect(byTestId('settings.themes.importDialog')).toBeNull();
  });

  it('explains that importing needs the desktop app in a browser', async () => {
    app = await openAppearance('default');
    const shown = toasts(app);
    byTestId('settings.themes.import')?.click();
    await until(() => shown.length > 0);
    expect(shown[0]).toMatch(/desktop/i);
  });
});

describe('New from current… and Open themes folder', () => {
  it('writes the current theme as a new file with every token, and shows it', async () => {
    const { preload, revealed } = electron();
    app = await openAppearance('default', preload);
    byTestId('settings.themes.newFromCurrent')?.click();
    await until(() => app?.mock.state.customThemes.has('graphite-light-copy') === true);
    const file = app.mock.state.customThemes.get('graphite-light-copy');
    expect(file).toMatchObject({
      version: 1,
      name: 'Graphite Light copy',
      kind: 'light',
      extends: 'graphite-light',
    });
    expect(Object.keys(file?.tokens ?? {})).toEqual([...UI_TOKENS]);
    expect(Object.keys(file?.env ?? {})).toEqual([...ENV_TOKENS]);
    await until(() => revealed.length === 1);
    expect(revealed[0]).toBe('/mock/themes/graphite-light-copy.json');
  });

  it('takes the next free file name when the copy exists', async () => {
    const { preload } = electron();
    app = await openAppearance('default', preload);
    byTestId('settings.themes.newFromCurrent')?.click();
    await until(() => app?.mock.state.customThemes.has('graphite-light-copy') === true);
    byTestId('settings.themes.newFromCurrent')?.click();
    await until(() => app?.mock.state.customThemes.has('graphite-light-copy-2') === true);
  });

  it('opens the themes folder in the file manager', async () => {
    const { preload, revealed } = electron();
    app = await openAppearance('default', preload);
    byTestId('settings.themes.openFolder')?.click();
    await until(() => revealed.length === 1);
    expect(revealed[0]).toBe('/mock/themes');
  });
});

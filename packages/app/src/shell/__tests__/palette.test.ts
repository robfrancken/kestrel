import { afterEach, describe, expect, it } from 'vitest';

import { calls, fixtureFeature } from './fixtures/everything';
import { byTestId, CONNECTION_IDS, mountTestApp, openConnection, settle, type TestApp } from './harness';

// Design language D3 (§3 item 6), Review Focus 3: the command palette on the shared palette frame keeps its keyboard and
// screen-reader model; the selection is flat (a soft grey fill, UI design pass v2), matched characters stand out, the
// scope pill names the window's environment, and the footer shows the keys it answers.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function open(target: TestApp, query = ''): Promise<HTMLInputElement> {
  target.shell.palette.value = true;
  await settle();
  const input = byTestId('shell.palette.input') as HTMLInputElement;
  if (query !== '') {
    input.value = query;
    input.dispatchEvent(new Event('input'));
    await settle();
  }
  return input;
}

const press = async (input: HTMLElement, key: string): Promise<void> => {
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  await settle();
};
const options = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

describe('command palette', () => {
  it('is a combobox over a listbox whose active descendant follows the arrow keys', async () => {
    app = await mountTestApp();
    const input = await open(app);
    expect(input.getAttribute('role')).toBe('combobox');
    const list = byTestId('shell.palette.list');
    expect(list?.getAttribute('role')).toBe('listbox');
    expect(input.getAttribute('aria-controls')).toBe(list?.id);
    const [first, second] = options();
    expect(input.getAttribute('aria-activedescendant')).toBe(first?.id);
    await press(input, 'ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBe(second?.id);
    expect(second?.getAttribute('aria-selected')).toBe('true');
    await press(input, 'ArrowUp');
    await press(input, 'ArrowUp');
    expect(input.getAttribute('aria-activedescendant')).toBe(options().at(-1)?.id);
  });

  // UI design pass v2, board ShellPalette: the applets' commands are one group, Actions, with their category on the
  // right, after Go to; the shell's own keep their groups, alphabetically after it.
  it('puts the applets’ commands under Actions first, then the shell’s groups alphabetically, each named', async () => {
    app = await mountTestApp({ features: [{ feature: fixtureFeature, applet: 'database' }] });
    await open(app);
    const groups = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="shell.palette.list"] [role="group"]'),
    ];
    const labels = groups.map((g) => g.getAttribute('aria-label') ?? '');
    // Go to (the shell's places, and with a query the things Search finds) may come first; then Actions.
    const at = labels.indexOf('Actions');
    expect(labels.slice(0, at).every((label) => label === 'Go to')).toBe(true);
    const rest = labels.slice(at + 1);
    expect(rest.length).toBeGreaterThan(0);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
    for (const group of groups) expect(group.textContent).toContain(group.getAttribute('aria-label'));
    const actions = groups[at]?.querySelectorAll('[role="option"]') ?? [];
    // One accent for the whole app (principle 8): every icon is grey, bare, with no tile (calm-UI pass 20).
    for (const option of actions) {
      const icon = option.querySelector<HTMLElement>('[data-testid="shared.palette.icon"]');
      expect(icon?.classList.contains('text-text-2')).toBe(true);
      expect(icon?.className).not.toContain('bg-');
      expect(icon?.style.color).toBe('');
    }
  });

  it('draws the highlighted item flat on a soft grey fill', async () => {
    app = await mountTestApp();
    await open(app);
    const [first, second] = options();
    expect(first?.className).toContain('bg-neutral-soft');
    expect(second?.className).not.toContain('bg-neutral-soft');
  });

  it('reads a leading ">" as asking for commands only', async () => {
    app = await mountTestApp();
    await open(app, '> hello');
    expect(byTestId('shell.palette.item.fixture.hello')).not.toBeNull();
    expect(byTestId('shell.palette.empty')).toBeNull();
  });

  it('draws an icon on every row, a generic one for a command without its own', async () => {
    app = await mountTestApp();
    await open(app);
    const tiles = options().map((option) => option.querySelector('[data-testid="shared.palette.icon"]'));
    expect(tiles.length).toBeGreaterThan(1);
    for (const tile of tiles) expect(tile?.querySelector('svg') ?? null).toBeInstanceOf(SVGElement);
  });

  it('highlights the matched characters of a title', async () => {
    app = await mountTestApp();
    await open(app, 'hello');
    const item = byTestId('shell.palette.item.fixture.hello');
    const matched = [...(item?.querySelectorAll('[data-match]') ?? [])];
    expect(matched.map((el) => el.textContent).join('')).toBe('hello');
    expect(matched[0]?.className).toContain('text-accent-strong');
    expect(item?.textContent).toContain('Say hello');
  });

  it("keeps each command's shortcut as its trailing keycap", async () => {
    app = await mountTestApp();
    await open(app, 'hello');
    expect(
      byTestId('shell.palette.item.fixture.hello')?.querySelector(
        '[data-testid="shared.shortcut.fixture.hello"]',
      ),
    ).not.toBeNull();
  });

  // UI design pass v2, board ShellPalette: keycaps for move, open and ">" commands only.
  it('shows move, open and commands only in the footer, and no open with nothing to run', async () => {
    app = await mountTestApp();
    const input = await open(app);
    expect(byTestId('shell.palette.hint.move')?.textContent).toContain('move');
    expect(byTestId('shell.palette.hint.run')?.textContent).toContain('open');
    expect(byTestId('shell.palette.hint.commands')?.textContent).toContain('commands only');
    input.value = 'zzzzzzzz';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect(byTestId('shell.palette.empty')).not.toBeNull();
    expect(byTestId('shell.palette.hint.run')).toBeNull();
  });

  // UI clarity audit 2, item 33: a query that matches only commands that can't run here names them and why.
  it('lists matching commands that are off, with why, and runs none of them', async () => {
    app = await mountTestApp();
    calls.length = 0;
    const input = await open(app, 'only with a tab');
    // This applet's own, off: none runs here (another applet's get "From other applets:", applets.test.ts).
    expect(byTestId('shell.palette.empty')?.textContent).toContain('No command you can run here matches.');
    const hidden = byTestId('shell.palette.hidden.fixture.onlyWithTab');
    expect(hidden?.textContent).toContain('Only with a tab');
    expect(hidden?.textContent).toContain('Not available right now');
    expect(hidden?.getAttribute('aria-disabled')).toBe('true');
    expect(options().filter((option) => option.getAttribute('aria-disabled') !== 'true')).toHaveLength(0);
    await press(input, 'Enter');
    expect(calls).toEqual([]);
    expect(app.shell.palette.value).toBe(true);

    // A command with a reason gives it instead (the follow-up to item 33).
    app.shell.palette.value = false;
    await open(app, 'reopen closed tab');
    const reopen = byTestId('shell.palette.hidden.app.reopenClosedTab')?.textContent;
    expect(reopen).toContain('No closed tab to reopen here');
    expect(reopen).not.toContain('Not available right now');

    // A reason's params are i18n keys too: here, another command's title (#573 follow-up).
    app.shell.palette.value = false;
    await open(app, 'blocked by a reason');
    expect(byTestId('shell.palette.hidden.fixture.blocked')?.textContent).toContain('Press Say hello first');
  });

  it("names the window's environment in the scope pill, and has none without one", async () => {
    app = await mountTestApp();
    await open(app);
    expect(byTestId('shell.palette.scope')).toBeNull();
    app.shell.palette.value = false;
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await open(app);
    const scope = byTestId('shell.palette.scope');
    expect(scope?.textContent).toContain('local.sqlite · Local');
    expect(scope?.querySelector('[data-testid="shared.environmentBadge.local"]')).not.toBeNull();
  });

  it('runs the highlighted command with Enter and closes; Escape closes', async () => {
    app = await mountTestApp();
    let input = await open(app, 'hello');
    await press(input, 'Enter');
    expect(app.shell.palette.value).toBe(false);
    input = await open(app);
    await press(input, 'Escape');
    expect(app.shell.palette.value).toBe(false);
  });
});

import { appletName } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { createShellI18n } from '#app/i18n';
import { appFeature, type AppFeatureDeps } from '#app/shell/app-feature';
import type { AppletDefinition, CommandDefinition } from '#app/shell/types';
import { commandTitle, rankCommands } from '../commands';

// A command's title with params (UI clarity audit 2, cut item): the ⌥⌘1–9 commands name their applet, so the keymap
// editor, the palette and the menus tell them apart.

const i18n = createShellI18n().global;
const t = (key: string): string => i18n.t(key);
const label = (key: string, params?: Readonly<Record<string, string | number>>): string =>
  i18n.te(key) ? (params ? i18n.t(key, params) : i18n.t(key)) : key;

const applet = (id: string): AppletDefinition =>
  ({ id, title: `${id}.title` }) as unknown as AppletDefinition;

const switchCommands = (applets: AppletDefinition[]): CommandDefinition<unknown>[] =>
  (
    appFeature({ applets, panes: {}, isHome: () => false } as unknown as AppFeatureDeps).commands ?? []
  ).filter((c) => /^app\.switchApplet\d$/.test(c.id));

describe('commandTitle', () => {
  it('fills the title params', () => {
    expect(
      commandTitle({ title: 'shell.command.switchToApplet', titleParams: { applet: 'Labs' } }, label),
    ).toBe('Switch to Labs');
  });

  it('translates a title without params as before', () => {
    expect(commandTitle({ title: 'shell.command.commandPalette' }, label)).toBe(
      t('shell.command.commandPalette'),
    );
  });

  it('falls back without throwing on a param the string lacks, a missing param or an unknown key', () => {
    expect(() =>
      commandTitle({ title: 'shell.command.commandPalette', titleParams: { nope: 'x' } }, label),
    ).not.toThrow();
    expect(() =>
      commandTitle({ title: 'shell.command.switchToApplet', titleParams: {} }, label),
    ).not.toThrow();
    expect(commandTitle({ title: 'no.such.key', titleParams: { applet: 'x' } }, label)).toBe('no.such.key');
  });
});

describe('the Switch applet commands', () => {
  // One per applet, up to nine (hunt 5, design question 6): no shortcut for an applet that isn't there.
  it('name their applet in rail order, one per applet', () => {
    const titles = switchCommands([applet('database'), applet('code')]).map((c) => commandTitle(c, label));
    expect(titles).toEqual([`Switch to ${appletName('database')}`, `Switch to ${appletName('code')}`]);
  });

  it('number an applet the brand does not name', () => {
    expect(commandTitle(switchCommands([applet('labs')])[0]!, label)).toBe('Switch to applet 1');
  });

  it('are distinct palette entries', () => {
    const ranked = rankCommands(switchCommands([applet('database'), applet('code')]), '', label);
    expect(ranked).toHaveLength(2);
    expect(new Set(ranked.map((r) => r.title)).size).toBe(2);
  });
});

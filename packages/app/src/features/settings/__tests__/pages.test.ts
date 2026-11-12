import { describe, expect, it } from 'vitest';

import type { SettingsSectionDefinition } from '#app/shell/types';
import { groupedPages, pageOf, settingsPages } from '../composables/pages';

// UI design pass §2: Settings lists pages in five groups. A suite-wide section is a page of its own; every section of
// an applet is a part of that applet's page, under Tools, in the applets' order.

const section = (id: string, order: number, extra: Partial<SettingsSectionDefinition> = {}) => ({
  id,
  title: id,
  order,
  ...extra,
});

const sections: SettingsSectionDefinition[] = [
  section('ai', 77, { group: 'ai' }),
  section('general', 10, { group: 'you' }),
  section('grid', 30),
  section('code', 70),
  section('connections', 40),
  section('protection', 45, { group: 'safety' }),
  section('keymap', 60, { group: 'you' }),
  section('servers', 55, { group: 'projects' }),
].sort((a, b) => a.order - b.order);

const appletOf = new Map<string, string | null>([
  ['ai', null],
  ['general', null],
  ['grid', 'database'],
  ['code', 'code'],
  ['connections', 'database'],
  ['protection', null],
  ['keymap', null],
  ['servers', null],
]);

describe('settings pages', () => {
  const pages = settingsPages(sections, appletOf, ['database', 'code']);

  it('lists pages by group, then by order; an applet page holds its sections in order', () => {
    expect(pages.map((p) => [p.group, p.id])).toEqual([
      ['you', 'general'],
      ['you', 'keymap'],
      ['safety', 'protection'],
      ['projects', 'servers'],
      ['tools', 'database'],
      ['tools', 'code'],
      ['ai', 'ai'],
    ]);
    const database = pages.find((p) => p.id === 'database');
    expect(database?.applet).toBe('database');
    expect(database?.sections.map((s) => s.id)).toEqual(['grid', 'connections']);
    expect(pages.find((p) => p.id === 'general')?.applet).toBeNull();
  });

  it('puts the pages of applets it does not know after the others', () => {
    const more = settingsPages(
      [...sections, section('bench', 1)],
      new Map([...appletOf, ['bench', 'labs']]),
      ['database', 'code'],
    );
    expect(more.filter((p) => p.group === 'tools').map((p) => p.id)).toEqual(['database', 'code', 'labs']);
  });

  it('finds the page of a page id or of a section id', () => {
    expect(pageOf(pages, 'database')?.id).toBe('database');
    expect(pageOf(pages, 'connections')?.id).toBe('database');
    expect(pageOf(pages, 'keymap')?.id).toBe('keymap');
    expect(pageOf(pages, 'nothing')).toBeNull();
    expect(pageOf(pages, null)).toBeNull();
  });

  it('groups pages for the index, leaving out empty groups', () => {
    expect(groupedPages(pages.filter((p) => p.group !== 'projects')).map((g) => g.group)).toEqual([
      'you',
      'safety',
      'tools',
      'ai',
    ]);
  });
});

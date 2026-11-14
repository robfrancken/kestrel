import type { SettingsGroup, SettingsSectionDefinition } from '#app/shell/types';

// The pages of Settings (UI design pass §2). A suite-wide section is a page of its own in its group; the sections of
// an applet together make that applet's page under Tools, in `order`, with an "On this page" line.

export type SettingsPageGroup = SettingsGroup | 'tools';

/** The index's groups, top to bottom. */
export const PAGE_GROUPS: readonly SettingsPageGroup[] = ['you', 'safety', 'projects', 'tools', 'ai'];

export interface SettingsPage {
  /** The section's id, or the applet's id on an applet's page. */
  id: string;
  group: SettingsPageGroup;
  /** The applet of a Tools page; null on any other. */
  applet: string | null;
  /** In `order`. */
  sections: SettingsSectionDefinition[];
}

/**
 * Builds the pages from `sections` (sorted by `order`) and the registry's `appletOf.settingsSection`. Applet pages
 * follow `appletOrder`; an applet missing from it comes last.
 */
export function settingsPages(
  sections: readonly SettingsSectionDefinition[],
  appletOf: ReadonlyMap<string, string | null>,
  appletOrder: readonly string[],
): SettingsPage[] {
  const pages: SettingsPage[] = [];
  const byApplet = new Map<string, SettingsPage>();
  for (const section of sections) {
    const applet = appletOf.get(section.id) ?? null;
    if (applet === null) {
      pages.push({ id: section.id, group: section.group ?? 'you', applet: null, sections: [section] });
      continue;
    }
    let page = byApplet.get(applet);
    if (!page) {
      page = { id: applet, group: 'tools', applet, sections: [] };
      byApplet.set(applet, page);
      pages.push(page);
    }
    page.sections.push(section);
  }
  const appletRank = (page: SettingsPage): number => {
    const index = page.applet === null ? 0 : appletOrder.indexOf(page.applet);
    return index === -1 ? appletOrder.length : index;
  };
  // Array sort is stable: pages of one group keep their sections' order.
  return pages.sort(
    (a, b) => PAGE_GROUPS.indexOf(a.group) - PAGE_GROUPS.indexOf(b.group) || appletRank(a) - appletRank(b),
  );
}

/** The page with this id, or the page holding the section with this id. */
export function pageOf(pages: readonly SettingsPage[], id: string | null): SettingsPage | null {
  if (id === null) return null;
  return pages.find((p) => p.id === id) ?? pages.find((p) => p.sections.some((s) => s.id === id)) ?? null;
}

/** The index's groups, each with its pages; a group with none is left out. */
export function groupedPages(
  pages: readonly SettingsPage[],
): { group: SettingsPageGroup; pages: SettingsPage[] }[] {
  return PAGE_GROUPS.map((group) => ({ group, pages: pages.filter((p) => p.group === group) })).filter(
    (g) => g.pages.length > 0,
  );
}

import { suiteError, isAppletId } from '@suite/contracts';
import type { AsyncComponentLoader } from 'vue';

import { checkHandoffCommand } from '../services/handoffs';
import type {
  AppletDefinition,
  CommandDefinition,
  FeatureDefinition,
  MenuContribution,
  PageDefinition,
  PanelDefinition,
  ResultViewDefinition,
  SettingsSectionDefinition,
  StatusBarItemDefinition,
  SidebarItemDefinition,
  TabTypeDefinition,
} from './types';
import { isResultViewId } from './types';

// The applet and feature registry (WP 0.4 item 3, spec 01 §3.2–3.3). Applets are discovered from
// `applets/*/applet.ts`; features from `applets/<applet>/features/*/feature.ts` (they belong to that applet) and
// `features/*/feature.ts` (suite-wide). A duplicate applet, feature, command, tab type, panel, result view, status bar
// item, sidebar item, page or settings section throws at startup.

/** A feature and the applet whose folder holds it (null: suite-wide). */
export interface FeatureEntry {
  feature: FeatureDefinition;
  applet: string | null;
}

export interface Registry {
  /** Sorted by `order`, then id. */
  applets: readonly AppletDefinition[];
  features: readonly FeatureDefinition[];
  /** In registration order. */
  commands: ReadonlyMap<string, CommandDefinition<unknown>>;
  tabTypes: ReadonlyMap<string, TabTypeDefinition<unknown>>;
  /** Sorted by `order`, then id. */
  panels: readonly PanelDefinition[];
  /** Sorted by `order`, then id (WP 5.15). */
  resultViews: readonly ResultViewDefinition[];
  statusBarItems: readonly StatusBarItemDefinition[];
  /** Sorted by `order`, then id. */
  sidebarItems: readonly SidebarItemDefinition[];
  /** By id. */
  pages: ReadonlyMap<string, PageDefinition>;
  /** Suite-wide dialogs' hosts, in registration order. */
  overlays: readonly AsyncComponentLoader[];
  settingsSections: readonly SettingsSectionDefinition[];
  menus: readonly MenuContribution[];
  /** The applet that owns each feature, command, tab type, panel, status bar item and settings section (null: none). */
  appletOf: {
    feature: ReadonlyMap<string, string | null>;
    command: ReadonlyMap<string, string | null>;
    tabType: ReadonlyMap<string, string | null>;
    panel: ReadonlyMap<string, string | null>;
    statusBarItem: ReadonlyMap<string, string | null>;
    settingsSection: ReadonlyMap<string, string | null>;
  };
  /** Welcome views by applet id (null: a suite-wide feature's). */
  welcomeViews: ReadonlyMap<string | null, AsyncComponentLoader>;
}

/** Sorts contributions by `order`, then id. */
export const byOrder = <T extends { order?: number; id: string }>(a: T, b: T): number =>
  (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id);

const entryOf = (item: FeatureDefinition | FeatureEntry): FeatureEntry =>
  'feature' in item ? item : { feature: item, applet: null };

/**
 * Merges applet and feature definitions; throws INTERNAL on any duplicate, naming both owners. A plain
 * FeatureDefinition is suite-wide.
 */
export function buildRegistry(
  features: readonly (FeatureDefinition | FeatureEntry)[],
  applets: readonly AppletDefinition[] = [],
): Registry {
  const owners = new Map<string, string>();
  const claim = (kind: string, id: string, owner: string): void => {
    const key = `${kind}\u0000${id}`;
    const previous = owners.get(key);
    if (previous !== undefined)
      throw suiteError('INTERNAL', `Duplicate ${kind} "${id}" in "${previous}" and "${owner}"`);
    owners.set(key, owner);
  };
  for (const applet of applets) {
    if (!isAppletId(applet.id))
      throw suiteError('INTERNAL', `Applet id "${applet.id}" must be lowercase letters and digits`);
    claim('applet', applet.id, `applets/${applet.id}`);
  }
  const appletIds = new Set(applets.map((a) => a.id));
  const commands = new Map<string, CommandDefinition<unknown>>();
  const tabTypes = new Map<string, TabTypeDefinition<unknown>>();
  const panels: PanelDefinition[] = [];
  const resultViews: ResultViewDefinition[] = [];
  const statusBarItems: StatusBarItemDefinition[] = [];
  const sidebarItems: SidebarItemDefinition[] = [];
  const pages = new Map<string, PageDefinition>();
  const overlays: AsyncComponentLoader[] = [];
  const settingsSections: SettingsSectionDefinition[] = [];
  const menus: MenuContribution[] = [];
  const appletOf = {
    feature: new Map<string, string | null>(),
    command: new Map<string, string | null>(),
    tabType: new Map<string, string | null>(),
    panel: new Map<string, string | null>(),
    statusBarItem: new Map<string, string | null>(),
    settingsSection: new Map<string, string | null>(),
  };
  const welcomeViews = new Map<string | null, AsyncComponentLoader>();
  const entries = features.map(entryOf);
  for (const { feature, applet } of entries) {
    if (!/^[a-z][a-z0-9-]*$/.test(feature.id))
      throw suiteError('INTERNAL', `Feature id "${feature.id}" is not kebab-case`);
    if (applet !== null && !appletIds.has(applet))
      throw suiteError('INTERNAL', `Feature "${feature.id}" is in applets/${applet}, which has no applet.ts`);
    claim('feature', feature.id, feature.id);
    appletOf.feature.set(feature.id, applet);
    for (const command of feature.commands ?? []) {
      claim('command', command.id, feature.id);
      checkHandoffCommand(command, feature.id);
      commands.set(command.id, command);
      appletOf.command.set(command.id, applet);
    }
    for (const tabType of feature.tabTypes ?? []) {
      claim('tab type', tabType.type, feature.id);
      tabTypes.set(tabType.type, tabType);
      appletOf.tabType.set(tabType.type, applet);
    }
    for (const panel of feature.panels ?? []) {
      claim('panel', panel.id, feature.id);
      panels.push(panel);
      appletOf.panel.set(panel.id, applet);
    }
    for (const view of feature.resultViews ?? []) {
      if (!isResultViewId(view.id))
        throw suiteError(
          'INTERNAL',
          `Feature "${feature.id}" has a result view id "${view.id}" that isn't valid`,
        );
      claim('result view', view.id, feature.id);
      resultViews.push(view);
    }
    for (const item of feature.statusBarItems ?? []) {
      claim('status bar item', item.id, feature.id);
      statusBarItems.push(item);
      appletOf.statusBarItem.set(item.id, applet);
    }
    for (const item of feature.sidebarItems ?? []) {
      claim('sidebar item', item.id, feature.id);
      sidebarItems.push(item);
    }
    for (const page of feature.pages ?? []) {
      claim('page', page.id, feature.id);
      pages.set(page.id, page);
    }
    overlays.push(...(feature.overlays ?? []));
    for (const section of feature.settingsSections ?? []) {
      claim('settings section', section.id, feature.id);
      const owner = section.applet ?? applet;
      if (owner === null && section.group === undefined)
        throw suiteError(
          'INTERNAL',
          `Settings section "${section.id}" of "${feature.id}" needs a group or an applet`,
        );
      settingsSections.push(section);
      appletOf.settingsSection.set(section.id, owner);
    }
    menus.push(...(feature.menus ?? []));
    if (feature.welcomeView) {
      if (welcomeViews.has(applet))
        throw suiteError(
          'INTERNAL',
          `Two features of ${applet === null ? 'the suite' : `applet "${applet}"`} provide a welcome view ("${feature.id}" is the second)`,
        );
      welcomeViews.set(applet, feature.welcomeView);
    }
  }
  return {
    applets: [...applets].sort(byOrder),
    features: entries.map((e) => e.feature),
    commands,
    tabTypes,
    panels: panels.sort(byOrder),
    resultViews: resultViews.sort(byOrder),
    statusBarItems: statusBarItems.sort(byOrder),
    sidebarItems: sidebarItems.sort(byOrder),
    pages,
    overlays,
    settingsSections: settingsSections.sort(byOrder),
    menus,
    appletOf,
    welcomeViews,
  };
}

/** Whether something owned by `owner` (an applet id, or null for suite-wide) shows while `active` is on screen. */
export function inApplet(owner: string | null | undefined, active: string): boolean {
  return owner === null || owner === undefined || owner === active;
}

type FeatureModule = { default?: FeatureDefinition };
type AppletModule = { default?: AppletDefinition };

/**
 * Checks discovered feature modules: each default-exports a feature whose id equals its folder name. A feature under
 * `applets/<applet>/features/` belongs to that applet.
 */
export function featuresFromModules(modules: Record<string, FeatureModule>): FeatureEntry[] {
  return Object.entries(modules)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, module]) => {
      const match = /(?:applets\/([^/]+)\/)?features\/([^/]+)\/feature\.ts$/.exec(path);
      const folder = match?.[2] ?? path;
      const applet = match?.[1] ?? null;
      const where = `${applet === null ? '' : `applets/${applet}/`}features/${folder}`;
      if (!module.default) throw suiteError('INTERNAL', `${where}/feature.ts has no default export`);
      if (module.default.id !== folder)
        throw suiteError(
          'INTERNAL',
          `Feature id "${module.default.id}" must equal its folder name "${folder}"`,
        );
      return { feature: module.default, applet };
    });
}

/** Checks discovered applet modules: each default-exports an applet whose id equals its folder name. */
export function appletsFromModules(modules: Record<string, AppletModule>): AppletDefinition[] {
  return Object.entries(modules)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, module]) => {
      const folder = /applets\/([^/]+)\/applet\.ts$/.exec(path)?.[1] ?? path;
      if (!module.default) throw suiteError('INTERNAL', `applets/${folder}/applet.ts has no default export`);
      if (module.default.id !== folder)
        throw suiteError(
          'INTERNAL',
          `Applet id "${module.default.id}" must equal its folder name "${folder}"`,
        );
      return module.default;
    });
}

/** Every `applets/<id>/applet.ts`, found at build time. */
export function discoverApplets(): AppletDefinition[] {
  return appletsFromModules(import.meta.glob<AppletModule>('../applets/*/applet.ts', { eager: true }));
}

/** Every applet feature and suite-wide feature, found at build time. */
export function discoverFeatures(): FeatureEntry[] {
  return featuresFromModules(
    import.meta.glob<FeatureModule>(['../features/*/feature.ts', '../applets/*/features/*/feature.ts'], {
      eager: true,
    }),
  );
}

/** Every applet's, applet feature's and suite-wide feature's `locales/en.json` catalog, found at build time. */
export function discoverFeatureLocales(): Record<string, unknown>[] {
  const modules = import.meta.glob<{ default: Record<string, unknown> }>(
    [
      '../features/*/locales/en.json',
      '../applets/*/locales/en.json',
      '../applets/*/features/*/locales/en.json',
    ],
    { eager: true },
  );
  return Object.keys(modules)
    .sort()
    .map((path) => modules[path]?.default ?? {});
}

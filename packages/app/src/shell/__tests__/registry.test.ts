import { FileText } from '@lucide/vue';
import { describe, expect, it } from 'vitest';

import { appletsFromModules, buildRegistry, discoverApplets, featuresFromModules } from '../registry';
import type { FeatureDefinition } from '../types';

// WP 0.4 acceptance criterion 8: duplicates throw at startup, naming both features.

const component = () => Promise.resolve({});
const feature = (id: string, extra: Partial<FeatureDefinition> = {}): FeatureDefinition => ({ id, ...extra });

describe('the feature registry', () => {
  it('throws on a duplicate command id or tab type', () => {
    const command = { id: 'x.run', title: 't', run: () => undefined };
    expect(() =>
      buildRegistry([feature('a', { commands: [command] }), feature('b', { commands: [command] })]),
    ).toThrow('Duplicate command "x.run" in "a" and "b"');
    const tab = { type: 'x.tab', component, icon: FileText, title: () => 't' };
    expect(() =>
      buildRegistry([feature('a', { tabTypes: [tab] }), feature('b', { tabTypes: [tab] })]),
    ).toThrow(/Duplicate tab type "x\.tab"/);
  });

  it('throws on duplicate features, panels, status bar items and settings sections', () => {
    expect(() => buildRegistry([feature('a'), feature('a')])).toThrow(/Duplicate feature "a"/);
    const panel = { id: 'p', location: 'right' as const, title: 't', icon: FileText, component };
    expect(() =>
      buildRegistry([feature('a', { panels: [panel] }), feature('b', { panels: [panel] })]),
    ).toThrow(/Duplicate panel/);
    const item = { id: 's', align: 'left' as const, order: 1, component };
    expect(() =>
      buildRegistry([feature('a', { statusBarItems: [item] }), feature('b', { statusBarItems: [item] })]),
    ).toThrow(/Duplicate status bar item/);
    const section = { id: 'k', title: 't', order: 1, group: 'you' as const };
    expect(() =>
      buildRegistry([
        feature('a', { settingsSections: [section] }),
        feature('b', { settingsSections: [section] }),
      ]),
    ).toThrow(/Duplicate settings section/);
  });

  it('collects result views, sorted by order, and throws on a duplicate or a malformed id (WP 5.15)', () => {
    const view = (id: string, order?: number) => ({
      id,
      title: 't',
      component,
      ...(order === undefined ? {} : { order }),
    });
    const registry = buildRegistry([
      feature('a', { resultViews: [view('late', 2)] }),
      feature('b', { resultViews: [view('early', 1)] }),
    ]);
    expect(registry.resultViews.map((v) => v.id)).toEqual(['early', 'late']);
    expect(() =>
      buildRegistry([
        feature('a', { resultViews: [view('chart')] }),
        feature('b', { resultViews: [view('chart')] }),
      ]),
    ).toThrow('Duplicate result view "chart" in "a" and "b"');
    for (const id of ['Chart', '__proto__', 'a b', '', 'constructor'])
      expect(() => buildRegistry([feature('a', { resultViews: [view(id)] })]), id).toThrow(/result view/);
  });

  it('allows one welcome view per applet and kebab-case ids only', () => {
    expect(() =>
      buildRegistry([feature('a', { welcomeView: component }), feature('b', { welcomeView: component })]),
    ).toThrow(/welcome view/);
    expect(() => buildRegistry([feature('NotKebab')])).toThrow(/kebab-case/);
  });

  it('sorts panels by order and keeps commands in registration order', () => {
    const registry = buildRegistry([
      feature('a', {
        panels: [
          { id: 'late', location: 'sidebar', title: 't', icon: FileText, component, order: 2 },
          { id: 'early', location: 'sidebar', title: 't', icon: FileText, component, order: 1 },
        ],
        commands: [
          { id: 'a.z', title: 't', run: () => undefined },
          { id: 'a.a', title: 't', run: () => undefined },
        ],
      }),
    ]);
    expect(registry.panels.map((p) => p.id)).toEqual(['early', 'late']);
    expect([...registry.commands.keys()]).toEqual(['a.z', 'a.a']);
  });

  it('requires each discovered feature’s id to equal its folder name', () => {
    expect(
      featuresFromModules({ '../features/explorer/feature.ts': { default: feature('explorer') } }).map(
        (f) => f.feature.id,
      ),
    ).toEqual(['explorer']);
    expect(() =>
      featuresFromModules({ '../features/explorer/feature.ts': { default: feature('tree') } }),
    ).toThrow(/must equal its folder name/);
    expect(() => featuresFromModules({ '../features/x/feature.ts': {} })).toThrow(/no default export/);
  });

  it('registers applets in order and records which applet owns each contribution', () => {
    const icon = FileText;
    const registry = buildRegistry(
      [
        feature('suite-wide', { commands: [{ id: 'suite.cmd', title: 't', run: () => undefined }] }),
        {
          applet: 'labs',
          feature: feature('bench', {
            commands: [{ id: 'bench.run', title: 't', run: () => undefined }],
            panels: [{ id: 'bench.tree', location: 'sidebar', title: 't', icon, component }],
            welcomeView: component,
          }),
        },
        { applet: 'database', feature: feature('explorer', { welcomeView: component }) },
      ],
      [
        { id: 'labs', title: 't', icon, order: 2 },
        { id: 'database', title: 't', icon, order: 1 },
      ],
    );
    expect(registry.applets.map((a) => a.id)).toEqual(['database', 'labs']);
    expect(registry.appletOf.command.get('suite.cmd')).toBeNull();
    expect(registry.appletOf.command.get('bench.run')).toBe('labs');
    expect(registry.appletOf.panel.get('bench.tree')).toBe('labs');
    expect([...registry.welcomeViews.keys()]).toEqual(['labs', 'database']);
  });

  it("knows each settings section's applet, and throws on a suite-wide section with neither a group nor an applet (UI-2)", () => {
    const icon = FileText;
    const registry = buildRegistry(
      [
        feature('settings', {
          settingsSections: [
            { id: 'general', title: 't', order: 1, group: 'you' },
            { id: 'grid', title: 't', order: 2, applet: 'labs' },
          ],
        }),
        {
          applet: 'labs',
          feature: feature('bench', { settingsSections: [{ id: 'bench', title: 't', order: 2 }] }),
        },
      ],
      [{ id: 'labs', title: 't', icon, order: 1 }],
    );
    expect(registry.appletOf.settingsSection.get('general')).toBeNull();
    expect(registry.appletOf.settingsSection.get('grid')).toBe('labs');
    expect(registry.appletOf.settingsSection.get('bench')).toBe('labs');
    expect(() =>
      buildRegistry([feature('loose', { settingsSections: [{ id: 'loose', title: 't', order: 1 }] })]),
    ).toThrow(/Settings section "loose" of "loose" needs a group or an applet/);
  });

  it('throws on a duplicate or malformed applet id, and on a feature of an unregistered applet', () => {
    const applet = { id: 'labs', title: 't', icon: FileText, order: 1 };
    expect(() => buildRegistry([], [applet, applet])).toThrow(/Duplicate applet "labs"/);
    expect(() => buildRegistry([], [{ ...applet, id: 'My-Labs' }])).toThrow(/lowercase letters and digits/);
    expect(() => buildRegistry([{ applet: 'ghost', feature: feature('a') }])).toThrow(/applets\/ghost/);
  });

  it('allows one welcome view per applet', () => {
    const applet = { id: 'labs', title: 't', icon: FileText, order: 1 };
    expect(() =>
      buildRegistry(
        [
          { applet: 'labs', feature: feature('a', { welcomeView: component }) },
          { applet: 'labs', feature: feature('b', { welcomeView: component }) },
        ],
        [applet],
      ),
    ).toThrow(/applet "labs"/);
  });

  it('finds features inside applet folders and applets in theirs', () => {
    expect(
      featuresFromModules({
        '../applets/database/features/explorer/feature.ts': { default: feature('explorer') },
        '../features/settings/feature.ts': { default: feature('settings') },
      }),
    ).toEqual([
      { applet: 'database', feature: feature('explorer') },
      { applet: null, feature: feature('settings') },
    ]);
    const applet = { id: 'labs', title: 't', icon: FileText, order: 1 };
    expect(appletsFromModules({ '../applets/labs/applet.ts': { default: applet } })).toEqual([applet]);
    expect(() => appletsFromModules({ '../applets/lab/applet.ts': { default: applet } })).toThrow(
      /must equal its folder name/,
    );
    expect(() => appletsFromModules({ '../applets/x/applet.ts': {} })).toThrow(/no default export/);
  });

  it('discovers every applet', () => {
    expect(discoverApplets().map((a) => a.id)).toEqual([
      'code',
      'database',
      'deploy',
      'monitor',
      'review',
      'sites',
    ]);
  });
});

import { FileText, ListTree, PanelBottom, PanelRight } from '@lucide/vue';

import { defineFeature, type CommandContext } from '#app/shell/types';

// A test-only feature that registers one of every extension point (WP 0.4 acceptance criterion 1).

export const calls: { command: string; source: CommandContext['source'] }[] = [];
export const confirmations: unknown[] = [];

export const fixtureCatalog = {
  fixture: {
    category: 'Fixture',
    hello: 'Say hello',
    openNote: 'Open a note',
    onlyWithTab: 'Only with a tab',
    tree: 'Fixture tree',
    detail: 'Fixture detail',
    log: 'Fixture log',
    settings: 'Fixture settings',
  },
};

export const fixtureFeature = defineFeature({
  id: 'fixture',
  tabTypes: [
    {
      type: 'fixture.note',
      component: () => import('./FixtureTab.vue'),
      icon: FileText,
      title: (tab) => `Note ${(tab.payload as { text: string }).text}`,
      canClose: (tab) => {
        const payload = tab.payload as { locked?: boolean; explode?: boolean };
        if (payload.explode) throw new Error('canClose failed');
        return !payload.locked;
      },
    },
  ],
  commands: [
    {
      id: 'fixture.hello',
      title: 'fixture.hello',
      category: 'fixture.category',
      keybinding: { key: 'Mod+Alt+H' },
      run: (_args, ctx) => {
        calls.push({ command: 'fixture.hello', source: ctx.source });
      },
    },
    {
      id: 'fixture.onlyWithTab',
      title: 'fixture.onlyWithTab',
      category: 'fixture.category',
      keybinding: { key: 'Mod+Alt+J' },
      when: (ctx) => ctx['tab.id'] !== null,
      run: (_args, ctx) => {
        calls.push({ command: 'fixture.onlyWithTab', source: ctx.source });
      },
    },
  ],
  menus: [{ menu: 'app.view', command: 'fixture.hello', group: '9-fixture' }],
  panels: [
    {
      id: 'fixture.tree',
      location: 'sidebar',
      title: 'fixture.tree',
      icon: ListTree,
      component: () => import('./FixturePanel.vue'),
    },
    {
      id: 'fixture.detail',
      location: 'right',
      title: 'fixture.detail',
      icon: PanelRight,
      component: () => import('./FixturePanel.vue'),
    },
    {
      id: 'fixture.log',
      location: 'bottom',
      title: 'fixture.log',
      icon: PanelBottom,
      component: () => import('./FixturePanel.vue'),
    },
  ],
  statusBarItems: [
    { id: 'fixture.status', align: 'right', order: 1, component: () => import('./FixtureStatus.vue') },
  ],
  settingsSections: [
    { id: 'fixture.settings', title: 'fixture.settings', order: 1, keys: ['grid.nullText'] },
  ],
  setup(ctx) {
    ctx.services.register('executionConfirm', {
      confirm: (request) => {
        confirmations.push(request);
        return Promise.resolve(true);
      },
    });
  },
});

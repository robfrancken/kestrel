import { FileText, ListTree, PanelBottom, PanelRight } from '@lucide/vue';

import { gate } from '#app/shell/gate';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { defineFeature, type CommandContext } from '#app/shell/types';

// A test-only feature that registers one of every extension point (WP 0.4 acceptance criterion 1).

export const calls: { command: string; source: CommandContext['source'] }[] = [];
export const confirmations: unknown[] = [];
/** Each time a note asked about its unsaved work, with what was on screen then (hunt 5 F11, F12). */
export const closingAsks: {
  tabId: string;
  reason: string;
  activeTab: string | null;
  connection: string | null;
  covered: boolean;
}[] = [];

export const fixtureCatalog = {
  fixture: {
    category: 'Fixture',
    hello: 'Say hello',
    openNote: 'Open a note',
    onlyWithTab: 'Only with a tab',
    blocked: 'Blocked by a reason',
    useFirst: 'Press {command} first',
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
      // `unsaved` lists the reasons the note asks about; `keep` answers Cancel. `fails` makes the check or the question
      // throw; `hangs` asks a question that is never answered.
      closing: (tab, reason) => {
        const payload = tab.payload as {
          text: string;
          unsaved?: string[];
          keep?: boolean;
          fails?: 'check' | 'question';
          hangs?: boolean;
        };
        // The message quotes the tab's text, as an error from a real check might.
        if (payload.fails === 'check') throw new Error(`closing failed on ${payload.text}`);
        if (!payload.unsaved?.includes(reason)) return null;
        return () => {
          if (payload.fails === 'question')
            return Promise.reject(new Error(`question failed on ${payload.text}`));
          const workspace = useWorkspaceStore();
          closingAsks.push({
            tabId: tab.id,
            reason,
            activeTab: workspace.activeTab?.id ?? null,
            connection: workspace.activeConnectionId,
            covered: workspace.covered,
          });
          if (payload.hangs) return new Promise<boolean>(() => undefined);
          return Promise.resolve(!payload.keep);
        };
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
    {
      // A reason that names another command by its title (gate's params).
      id: 'fixture.blocked',
      title: 'fixture.blocked',
      category: 'fixture.category',
      ...gate([() => false, 'fixture.useFirst', { command: 'fixture.hello' }]),
      run: (_args, ctx) => {
        calls.push({ command: 'fixture.blocked', source: ctx.source });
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
    { id: 'fixture.settings', title: 'fixture.settings', order: 1, group: 'you', keys: ['grid.nullText'] },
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

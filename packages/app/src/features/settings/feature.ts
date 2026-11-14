import { Copy, Settings } from '@lucide/vue';

import { errorText } from '#app/shared/error-text';
import { defineFeature, type FeatureContext } from '#app/shell/types';
import { createSettingsUi, type SettingsUi } from './composables/state';
import { appearanceSection } from './sections/appearance';
import { cloudToolsSection, connectionsSection } from './sections/connections';
import { editorSection } from './sections/editor';
import { generalSection } from './sections/general';
import { gridSection } from './sections/grid';
import { historySection } from './sections/history';
import { keymapSection } from './sections/keymap';
import { privacySection } from './sections/privacy';
import { protectionSection } from './sections/protection';

// Settings, keymap and themes (WP 2.7): a suite-wide feature, shown as a page in the main area (UI design pass §2, the
// shell's pages from UI-1).

/** The running app's feature context and view state; commands run outside components. */
let session: { ctx: FeatureContext; ui: SettingsUi } | null = null;

function open(args: unknown): void {
  if (!session) return;
  const section = (args as { section?: unknown } | undefined)?.section;
  session.ui.query.value = '';
  if (typeof section === 'string') session.ui.section.value = section;
  session.ctx.pages.open('settings');
}

/** Copies the core's diagnostics text (redacted by the core, APP-7) for a bug report. */
async function copyDiagnostics(): Promise<void> {
  if (!session) return;
  const { ctx } = session;
  try {
    const { text } = await ctx.core.app.diagnostics();
    await ctx.platform.clipboard.writeText(text);
    ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('settings.privacy.copied') });
  } catch (cause) {
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t('settings.privacy.copyFailed'),
      ...(cause instanceof Error ? { reason: errorText(cause, ctx.i18n) } : {}),
    });
  }
}

export default defineFeature({
  id: 'settings',
  commands: [
    {
      id: 'settings.open',
      title: 'settings.command.open',
      category: 'settings.category',
      icon: Settings,
      keybinding: { key: 'Mod+,' },
      run: (args) => open(args),
    },
    {
      id: 'settings.copyDiagnostics',
      title: 'settings.command.copyDiagnostics',
      category: 'settings.category',
      icon: Copy,
      run: () => copyDiagnostics(),
    },
  ],
  menus: [
    { menu: 'app.file', command: 'settings.open', group: '8-settings' },
    { menu: 'app.help', command: 'settings.copyDiagnostics', group: '5-report', order: 2 },
  ],
  pages: [
    { id: 'settings', title: 'settings.title', component: () => import('./components/SettingsView.vue') },
  ],
  settingsSections: [
    generalSection,
    appearanceSection,
    editorSection,
    gridSection,
    connectionsSection,
    cloudToolsSection,
    protectionSection,
    historySection,
    keymapSection,
    privacySection,
  ],
  setup(ctx) {
    const current = { ctx, ui: createSettingsUi() };
    session = current;
    return () => {
      if (session === current) session = null;
    };
  },
});

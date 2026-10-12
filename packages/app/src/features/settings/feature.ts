import { Copy, Settings, SunMoon } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '../../shell/types';
import SettingsHost from './components/SettingsHost.vue';
import { createHost, shellFor, type Host } from './composables/host';
import { createSettingsUi, type SettingsUi } from './composables/state';
import { connectionsSection } from './sections/connections';
import { editorSection } from './sections/editor';
import { generalSection } from './sections/general';
import { gridSection } from './sections/grid';
import { historySection } from './sections/history';
import { keymapSection } from './sections/keymap';
import { privacySection } from './sections/privacy';

// Settings, keymap and themes (WP 2.7): a suite-wide feature. The view is a large dialog because shell tabs belong
// to a connection, and settings must open without one.

/** The running app's feature context, view state and dialog host; commands run outside components. */
let session: { ctx: FeatureContext; ui: SettingsUi; host: Host } | null = null;

function open(args: unknown): void {
  if (!session) return;
  const section = (args as { section?: unknown } | undefined)?.section;
  session.host.ensure();
  session.ui.query.value = '';
  if (typeof section === 'string') session.ui.section.value = section;
  session.ui.open.value = true;
}

async function toggleTheme(): Promise<void> {
  if (!session) return;
  const shell = shellFor(session.ctx);
  const dark = document.documentElement.classList.contains('dark');
  await shell.settings.set('appearance.theme', dark ? 'light' : 'dark');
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
      ...(cause instanceof Error ? { description: cause.message } : {}),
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
      id: 'settings.toggleTheme',
      title: 'settings.command.toggleTheme',
      category: 'settings.category',
      icon: SunMoon,
      run: () => toggleTheme(),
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
  settingsSections: [
    generalSection,
    editorSection,
    gridSection,
    connectionsSection,
    historySection,
    keymapSection,
    privacySection,
  ],
  setup(ctx) {
    const current = { ctx, ui: createSettingsUi(), host: createHost(ctx, SettingsHost) };
    session = current;
    return () => {
      current.host.dispose();
      if (session === current) session = null;
    };
  },
});

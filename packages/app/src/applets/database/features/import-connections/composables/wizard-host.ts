import type { ExternalSource } from '@suite/contracts';
import { createApp, inject, type App, type InjectionKey } from 'vue';

import type { FeatureContext } from '#app/shell/types';

// The wizard opens from the welcome view, where the shell renders no tab, panel or status bar, and the shell has no
// extension point for a feature's own dialog. So the command mounts the dialog as a small app of its own, next to the
// shell's, with the feature context injected (its core client, dialogs, platform and i18n).

export interface WizardContext {
  feature: FeatureContext;
  /** Reloads the shell's connections store after an import. */
  refreshConnections(): Promise<void>;
}

const WIZARD_CONTEXT: InjectionKey<WizardContext> = Symbol('import-connections.context');

export function useWizardContext(): WizardContext {
  const context = inject(WIZARD_CONTEXT, null);
  if (!context) throw new Error('The import wizard was mounted without its context');
  return context;
}

/** The feature's translate function, safe to destructure. */
export function useWizardT(): (key: string, params?: Record<string, unknown>) => string {
  const { feature } = useWizardContext();
  return (key, params) => feature.i18n.t(key, params);
}

let mounted: { app: App; el: HTMLElement } | null = null;

export function closeWizard(): void {
  if (!mounted) return;
  mounted.app.unmount();
  mounted.el.remove();
  mounted = null;
}

/** Shows the wizard, at `source`'s connections when given; does nothing when it is already open. */
export async function openWizard(context: WizardContext, source?: ExternalSource): Promise<void> {
  if (mounted) return;
  const { default: ImportWizard } = await import('../components/ImportWizard.vue');
  if (mounted) return;
  const el = document.createElement('div');
  el.dataset['testid'] = 'import-connections.root';
  document.body.append(el);
  const app = createApp(ImportWizard, {
    onClose: closeWizard,
    ...(source === undefined ? {} : { startAt: source }),
  });
  app.provide(WIZARD_CONTEXT, context);
  mounted = { app, el };
  app.mount(el);
}

import { suiteError } from '@suite/contracts';
import { createVNode, inject, render, type App, type Component } from 'vue';

import type { Shell } from '../../../shell/shell';
import { SHELL_KEY } from '../../../shell/use-shell';
import type { FeatureContext } from '../../../shell/types';

// The shell has no place where a suite-wide feature can put a dialog while no connection is open (the welcome view
// belongs to the connections feature, the status bar only shows with a connection). So the settings feature renders
// its own host next to the app, in the app's context (same i18n, Pinia and shell), found through the feature context
// its `setup` received. A shell overlay hook would replace this file.

/** The mounted app whose shell gave `ctx` to the features; null before it mounts. */
function appFor(ctx: FeatureContext): App | null {
  for (const el of document.querySelectorAll('[data-v-app]')) {
    const app = (el as Element & { __vue_app__?: App }).__vue_app__;
    if (app?.runWithContext(() => inject(SHELL_KEY, null))?.featureContext === ctx) return app;
  }
  return null;
}

/** The shell that gave `ctx` to the features. */
export function shellFor(ctx: FeatureContext): Shell {
  const shell = appFor(ctx)?.runWithContext(() => inject(SHELL_KEY, null));
  if (!shell) throw suiteError('INTERNAL', 'The settings feature ran before the app mounted');
  return shell;
}

export interface Host {
  /** Renders the component once, next to the app; later calls do nothing. */
  ensure(): void;
  dispose(): void;
}

export function createHost(ctx: FeatureContext, component: Component): Host {
  let container: HTMLElement | null = null;
  return {
    ensure() {
      if (container) return;
      const app = appFor(ctx);
      if (!app) throw suiteError('INTERNAL', 'The settings feature ran before the app mounted');
      container = document.createElement('div');
      container.dataset['testid'] = 'settings.host';
      document.body.append(container);
      const vnode = createVNode(component);
      vnode.appContext = app._context;
      render(vnode, container);
    },
    dispose() {
      if (!container) return;
      render(null, container);
      container.remove();
      container = null;
    },
  };
}

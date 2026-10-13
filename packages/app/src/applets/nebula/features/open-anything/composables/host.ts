import { suiteError } from '@suite/contracts';
import { createVNode, inject, render, type App, type Component } from 'vue';

import { SHELL_KEY } from '../../../../../shell/use-shell';
import type { FeatureContext } from '../../../../../shell/types';

// The shell has no overlay slot a feature can use while no connection is open (the status bar shows only with a
// connection, the welcome view belongs to the connections feature), and Open Anything must work then, to open a
// connection. So the palette renders its own host next to the app, in the app's context (same i18n, Pinia and
// shell), found through the feature context its `setup` received. A shell overlay hook would replace this file.

function appFor(ctx: FeatureContext): App | null {
  for (const el of document.querySelectorAll('[data-v-app]')) {
    const app = (el as Element & { __vue_app__?: App }).__vue_app__;
    if (app?.runWithContext(() => inject(SHELL_KEY, null))?.featureContext === ctx) return app;
  }
  return null;
}

export interface Host {
  /** Renders the component once, next to the app; later calls do nothing. */
  ensure(): void;
  dispose(): void;
}

export function createHost(ctx: FeatureContext, component: Component, props: Record<string, unknown>): Host {
  let container: HTMLElement | null = null;
  return {
    ensure() {
      if (container) return;
      const app = appFor(ctx);
      if (!app) throw suiteError('INTERNAL', 'Open Anything ran before the app mounted');
      container = document.createElement('div');
      container.dataset['testid'] = 'openAnything.host';
      document.body.append(container);
      const vnode = createVNode(component, props);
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

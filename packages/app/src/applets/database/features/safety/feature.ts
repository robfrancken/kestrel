import { createApp } from 'vue';

import { defineFeature, type FeatureContext } from '../../../../shell/types';
import { createConfirmQueue } from './composables/confirm-queue';
import { SAFETY_CONTEXT } from './composables/context';

// WP 2.6: safe-mode UX and environment cues (SAFE-1 UI, SAFE-2, SAFE-4). The feature replaces the shell's basic
// executionConfirm with the rich dialog; other features read the level from the `safety.level` context key.

/** Mounts the feature's dialogs in a small app of their own on <body>; they portal like any other overlay. */
function mountDialogs(ctx: FeatureContext, queue: ReturnType<typeof createConfirmQueue>): () => void {
  const el = document.createElement('div');
  el.dataset['testid'] = 'safety.host';
  document.body.append(el);
  let app: ReturnType<typeof createApp> | null = null;
  let disposed = false;
  void import('./components/SafetyHost.vue').then(({ default: SafetyHost }) => {
    if (disposed) return;
    app = createApp(SafetyHost, { queue });
    app.provide(SAFETY_CONTEXT, ctx);
    app.mount(el);
  });
  return () => {
    disposed = true;
    app?.unmount();
    el.remove();
  };
}

export default defineFeature({
  id: 'safety',
  setup(ctx) {
    const queue = createConfirmQueue();
    ctx.services.register('executionConfirm', { confirm: (request) => queue.push(request) });
    const unmount = mountDialogs(ctx, queue);
    return () => {
      queue.cancelAll();
      unmount();
    };
  },
});

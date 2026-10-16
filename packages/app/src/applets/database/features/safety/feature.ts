import { ShieldCheck } from '@lucide/vue';
import type { EnvironmentTag, SafeModeLevel } from '@suite/contracts';
import { createApp } from 'vue';
import { createI18n } from 'vue-i18n';

import { defineFeature, type FeatureContext } from '#app/shell/types';
import {
  createConfirmQueue,
  type ConfirmQueue,
  type ExecutionRequest,
  type LowerLevelRequest,
} from './composables/confirm-queue';
import { SAFETY_CONTEXT } from './composables/context';
import { createSafetyController, statusMenuOpen, type SafetyController } from './composables/safety';
import { watchWindowTitle } from './composables/window-title';

// WP 2.6: safe-mode UX and environment cues (SAFE-1 UI, SAFE-2, SAFE-4). The feature replaces the shell's basic
// executionConfirm with the rich dialog; other features read the level from the `safety.level` context key.

let controller: SafetyController | null = null;

/** Mounts the feature's dialogs in a small app of their own on <body>; they portal like any other overlay. */
function mountDialogs(
  ctx: FeatureContext,
  queue: ConfirmQueue<ExecutionRequest>,
  lowerQueue: ConfirmQueue<LowerLevelRequest>,
): () => void {
  const el = document.createElement('div');
  el.dataset['testid'] = 'safety.host';
  document.body.append(el);
  let app: ReturnType<typeof createApp> | null = null;
  let disposed = false;
  void import('./components/SafetyHost.vue').then(({ default: SafetyHost }) => {
    if (disposed) return;
    app = createApp(SafetyHost, { queue, lowerQueue });
    app.provide(SAFETY_CONTEXT, ctx);
    // The shared environment pill reads vue-i18n; this app has none, so give it one that answers from the shell's.
    // Only plain shell keys work through this bridge: `missing` drops interpolation params, and vue-i18n compiles
    // the text it returns as a message, so it must hold no `{`, `@` or `|` (the environment names don't).
    app.use(
      createI18n({
        legacy: false,
        locale: 'en',
        messages: { en: {} },
        missingWarn: false,
        missing: (_locale, key) => ctx.i18n.t(key),
      }),
    );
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
  commands: [
    {
      id: 'safety.changeLevel',
      title: 'safety.command.changeLevel',
      category: 'safety.category',
      icon: ShieldCheck,
      when: (c) => c['connection.id'] !== null,
      run: (args: { level?: SafeModeLevel | 'default'; connectionId?: string } | undefined) => {
        if (!args?.level) {
          statusMenuOpen.value = true;
          return false;
        }
        return controller?.changeLevel(args.level, args.connectionId) ?? false;
      },
    },
    {
      id: 'safety.setDefaultLevel',
      title: 'safety.command.setDefaultLevel',
      category: 'safety.category',
      palette: false,
      global: true,
      run: (args: { environment: EnvironmentTag; level: SafeModeLevel }) =>
        controller?.setDefaultLevel(args.environment, args.level) ?? false,
    },
  ],
  statusBarItems: [
    {
      id: 'safety.environment',
      align: 'left',
      order: 5,
      component: () => import('./components/EnvironmentStatus.vue'),
      when: (c) => c['connection.id'] !== null,
    },
    {
      id: 'safety.mode',
      align: 'left',
      order: 10,
      component: () => import('./components/SafeModeStatus.vue'),
      when: (c) => c['connection.id'] !== null,
    },
  ],
  settingsSections: [
    {
      id: 'safety',
      title: 'safety.settings.title',
      order: 40,
      // Declared so settings search finds the section (APP-8); the component renders them.
      keys: ['safety.defaultLevels', 'safety.typedConfirmationForProduction'],
      component: () => import('./components/SafetySettings.vue'),
    },
  ],
  setup(ctx) {
    const queue = createConfirmQueue<ExecutionRequest>();
    const lowerQueue = createConfirmQueue<LowerLevelRequest>();
    ctx.services.register('executionConfirm', { confirm: (request) => queue.push(request) });
    const safety = createSafetyController(ctx, lowerQueue);
    controller = safety;
    const unmount = mountDialogs(ctx, queue, lowerQueue);
    const stopTitle = watchWindowTitle(ctx);
    return () => {
      stopTitle();
      queue.cancelAll();
      lowerQueue.cancelAll();
      unmount();
      safety.dispose();
      if (controller === safety) controller = null;
      statusMenuOpen.value = false;
    };
  },
});

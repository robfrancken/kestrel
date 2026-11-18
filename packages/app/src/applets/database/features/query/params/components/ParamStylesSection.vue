<script setup lang="ts">
import { PARAMETER_STYLES, type ParameterStyle } from '@suite/contracts';
import { CommonCheckbox, CommonLabel } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';

// The "Query parameters" settings section (WP 5.13, plan §2.4): which placeholder styles the editor treats as
// parameters (query.parameterStyles), one checkbox each, with an example.
const settings = useSettingsStore();
const shell = useShell();
const { t } = useI18n();

function set(style: ParameterStyle, on: boolean): void {
  const current = settings.settings['query.parameterStyles'];
  // In the setting's own order, each style at most once.
  const next = PARAMETER_STYLES.filter((s) => (s === style ? on : current.includes(s)));
  settings.set('query.parameterStyles', next).catch(() => {
    shell.toasts.show({ kind: 'error', title: t('query.params.settings.saveFailed') });
  });
}
</script>

<template>
  <section class="grid gap-3" data-testid="query.settings.parameterStyles">
    <p class="text-text-2 text-xs">{{ t('query.params.settings.hint') }}</p>
    <fieldset class="grid gap-2" data-setting-key="query.parameterStyles">
      <legend class="sr-only">{{ t('query.params.settings.title') }}</legend>
      <div v-for="style in PARAMETER_STYLES" :key="style" class="flex items-center gap-2">
        <CommonCheckbox
          :id="`query-params-style-${style}`"
          :model-value="settings.settings['query.parameterStyles'].includes(style)"
          :data-testid="`query.settings.parameterStyles.${style}`"
          @update:model-value="(on) => set(style, on === true)"
        />
        <CommonLabel :for="`query-params-style-${style}`" class="text-sm">{{
          t(`query.params.settings.style.${style}`)
        }}</CommonLabel>
      </div>
    </fieldset>
  </section>
</template>

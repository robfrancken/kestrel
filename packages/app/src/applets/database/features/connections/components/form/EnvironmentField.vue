<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { effectiveSafety } from '#app/applets/database/features/connections/composables/format';
import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';

// The connection's environment (UI-4a, board NebAdd), with one line saying what its protection does: the level the
// connection runs at, its own safe mode or the environment's default (`safety.defaultLevels`).
const store = useConnectionDraftStore();
const settings = useSettingsStore();
const { t } = useI18n();

const ENVIRONMENTS: EnvironmentTag[] = ['local', 'development', 'testing', 'staging', 'production'];

const protection = computed(() => {
  const draft = store.draft;
  if (!draft) return '';
  const subject =
    draft.safeMode === 'default'
      ? t(`shell.environment.${draft.environment}`)
      : t('connections.form.protection.thisConnection');
  const level = effectiveSafety(draft, settings.settings['safety.defaultLevels']);
  return t(`connections.form.protection.${level}`, { subject });
});
</script>

<template>
  <div v-if="store.draft" class="grid gap-1.5">
    <CommonLabel for="connections-form-environment">{{ t('connections.form.environment') }}</CommonLabel>
    <CommonNativeSelect
      id="connections-form-environment"
      v-model="store.draft.environment"
      class="w-full"
      aria-describedby="connections-form-environment-hint"
      data-testid="connections.form.environment"
    >
      <CommonNativeSelectOption v-for="env in ENVIRONMENTS" :key="env" :value="env">{{
        t(`shell.environment.${env}`)
      }}</CommonNativeSelectOption>
    </CommonNativeSelect>
    <p
      id="connections-form-environment-hint"
      class="text-text-2 text-xs"
      data-testid="connections.form.environmentHint"
    >
      {{ protection }}
    </p>
  </div>
</template>

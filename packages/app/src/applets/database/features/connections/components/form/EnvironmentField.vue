<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { effectiveSafety } from '#app/applets/database/features/connections/composables/format';
import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import { SECTION_LABEL } from './cards';
import PickCards from './PickCards.vue';

// The connection's environment (UI-4a; UI-27, board NebAdd) as one row of pick cards, drawn alike: each with its
// colour's dot, its name and its protection in a few words. The level is the one the connection runs at: its own safe
// mode, or the environment's default (`safety.defaultLevels`), so the chosen card's line says it all.
const store = useConnectionDraftStore();
const settings = useSettingsStore();
const { t } = useI18n();

const ENVIRONMENTS: readonly EnvironmentTag[] = ['local', 'development', 'testing', 'staging', 'production'];

/** The level a connection in `env` would run at. */
const levelIn = (env: EnvironmentTag) =>
  store.draft
    ? effectiveSafety({ ...store.draft, environment: env }, settings.settings['safety.defaultLevels'])
    : 'off';
</script>

<template>
  <div v-if="store.draft" class="grid gap-2">
    <span id="connections-form-environment-label" :class="SECTION_LABEL">{{
      t('connections.form.environment')
    }}</span>
    <PickCards
      :model-value="store.draft.environment"
      :options="ENVIRONMENTS"
      test-id="connections.form.environment"
      labelledby="connections-form-environment-label"
      class="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-2"
      @update:model-value="(value) => store.draft && (store.draft.environment = value)"
    >
      <template #title="{ option }">
        <span
          class="size-2 shrink-0 rounded-full"
          :style="{ background: `var(--env-${option})` }"
          aria-hidden="true"
        />
        {{ t(`shell.environment.${option}`) }}
      </template>
      <template #default="{ option }">{{
        t(`connections.form.protectionShort.${levelIn(option)}`)
      }}</template>
    </PickCards>
  </div>
</template>

<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { CommonLabel, CommonRadioCard, CommonRadioCardGroup } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { effectiveSafety } from '#app/applets/database/features/connections/composables/format';
import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';

// The connection's environment (UI-4a; UI-27, board NebAdd) as pick cards: each with its colour's dot, its name and its
// protection in a few words, then one line saying what the chosen one's protection does. The level is the one the
// connection runs at: its own safe mode, or the environment's default (`safety.defaultLevels`).
const store = useConnectionDraftStore();
const settings = useSettingsStore();
const { t } = useI18n();

const ENVIRONMENTS: EnvironmentTag[] = ['local', 'development', 'testing', 'staging', 'production'];

/** The level a connection in `env` would run at. */
const levelIn = (env: EnvironmentTag) =>
  store.draft
    ? effectiveSafety({ ...store.draft, environment: env }, settings.settings['safety.defaultLevels'])
    : 'off';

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
  <div v-if="store.draft" class="grid gap-2">
    <CommonLabel
      id="connections-form-environment-label"
      class="text-text-3 text-xs font-medium tracking-wide uppercase"
      >{{ t('connections.form.environment') }}</CommonLabel
    >
    <CommonRadioCardGroup
      :model-value="store.draft.environment"
      class="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2"
      aria-labelledby="connections-form-environment-label"
      aria-describedby="connections-form-environment-hint"
      data-testid="connections.form.environment"
      @update:model-value="(value) => store.draft && (store.draft.environment = value as EnvironmentTag)"
    >
      <CommonRadioCard
        v-for="env in ENVIRONMENTS"
        :key="env"
        :value="env"
        :data-testid="`connections.form.environment.${env}`"
      >
        <template #title>
          <span
            class="size-2 shrink-0 rounded-full"
            :style="{ background: `var(--env-${env})` }"
            aria-hidden="true"
          />
          {{ t(`shell.environment.${env}`) }}
        </template>
        {{ t(`connections.form.protectionShort.${levelIn(env)}`) }}
      </CommonRadioCard>
    </CommonRadioCardGroup>
    <p
      id="connections-form-environment-hint"
      class="text-text-2 text-xs"
      data-testid="connections.form.environmentHint"
    >
      {{ protection }}
    </p>
  </div>
</template>

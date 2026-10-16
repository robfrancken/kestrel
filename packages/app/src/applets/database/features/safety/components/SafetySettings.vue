<script setup lang="ts">
import type { EnvironmentTag, SafeModeLevel } from '@suite/contracts';
import {
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSwitch,
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { LEVELS, levelKey } from '../composables/levels';

// The "Safety" settings section (WP 2.6 item 5): default level per environment, typed confirmation for production.
const settings = useSettingsStore();
const shell = useShell();
const { t } = useI18n();
const ENVIRONMENTS: readonly EnvironmentTag[] = ['local', 'development', 'testing', 'staging', 'production'];

function failed(): void {
  shell.toasts.show({ kind: 'error', title: t('safety.settings.saveFailed') });
}

async function setLevel(environment: EnvironmentTag, select: HTMLSelectElement): Promise<void> {
  const value = select.value;
  if (!LEVELS.includes(value as SafeModeLevel)) return;
  // Lowering production's default asks first (safety.setDefaultLevel); on Cancel the select shows the stored value.
  const saved = await shell.commands
    .execute('safety.setDefaultLevel', { environment, level: value as SafeModeLevel })
    .catch(() => (failed(), false));
  if (saved !== true) select.value = settings.settings['safety.defaultLevels'][environment];
}

function setTyped(value: boolean): void {
  settings.set('safety.typedConfirmationForProduction', value).catch(failed);
}
</script>

<template>
  <section class="grid gap-4" data-testid="safety.settings">
    <div class="grid gap-1">
      <h3 class="text-text-3 text-caption font-semibold tracking-[0.06em] uppercase">
        {{ t('safety.settings.defaultsTitle') }}
      </h3>
      <p class="text-text-2 text-xs">{{ t('safety.settings.defaultsHint') }}</p>
    </div>
    <CommonTable data-setting-key="safety.defaultLevels">
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead>{{ t('safety.settings.environment') }}</CommonTableHead>
          <CommonTableHead>{{ t('safety.settings.level') }}</CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow v-for="env in ENVIRONMENTS" :key="env">
          <CommonTableCell>
            <label :for="`safety-settings-${env}`">{{ t(`shell.environment.${env}`) }}</label>
          </CommonTableCell>
          <CommonTableCell>
            <CommonNativeSelect
              :id="`safety-settings-${env}`"
              :model-value="settings.settings['safety.defaultLevels'][env]"
              :data-testid="`safety.settings.level.${env}`"
              @change="(event: Event) => void setLevel(env, event.target as HTMLSelectElement)"
            >
              <CommonNativeSelectOption v-for="level in LEVELS" :key="level" :value="level">{{
                t(levelKey(level))
              }}</CommonNativeSelectOption>
            </CommonNativeSelect>
          </CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
    <div class="flex items-start gap-3" data-setting-key="safety.typedConfirmationForProduction">
      <CommonSwitch
        id="safety-settings-typed"
        :model-value="settings.settings['safety.typedConfirmationForProduction']"
        data-testid="safety.settings.typedConfirmation"
        @update:model-value="setTyped"
      />
      <div class="grid gap-1">
        <CommonLabel for="safety-settings-typed">{{ t('safety.settings.typedConfirmation') }}</CommonLabel>
        <p class="text-text-2 text-xs">{{ t('safety.settings.typedConfirmationHint') }}</p>
      </div>
    </div>
  </section>
</template>

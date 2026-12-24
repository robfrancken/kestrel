<script setup lang="ts">
import type { EnvironmentTag, SafeModeLevel } from '@suite/contracts';
import {
  CommonCard,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSettingRow,
  CommonSwitch,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { LEVELS, levelKey } from '../composables/levels';

// The "Safety" settings section (WP 2.6 item 5): default level per environment, typed confirmation for production;
// a settings row each (UI design pass §2), in a card as every other group of settings is (board SetNebula).

/** The page's other rows keep a slot after their control for Reset (SettingRow.vue): these end where theirs do. */
const BEFORE_RESET = 'me-9';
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
  <section class="flex flex-col" data-testid="safety.settings">
    <p class="text-text-2 mb-2 text-xs">{{ t('safety.settings.defaultsHint') }}</p>
    <CommonCard class="gap-0 px-4 py-1">
      <div class="flex flex-col" data-setting-key="safety.defaultLevels">
        <CommonSettingRow
          v-for="env in ENVIRONMENTS"
          :id="`safety-settings-${env}`"
          :key="env"
          :label="t('safety.settings.levelIn', { environment: t(`shell.environment.${env}`) })"
        >
          <div :class="BEFORE_RESET">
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
          </div>
        </CommonSettingRow>
      </div>
      <CommonSettingRow
        id="safety-settings-typed"
        :label="t('safety.settings.typedConfirmation')"
        :help="t('safety.settings.typedConfirmationHint')"
        data-setting-key="safety.typedConfirmationForProduction"
      >
        <template #default="{ describedBy }">
          <CommonSwitch
            id="safety-settings-typed"
            :class="BEFORE_RESET"
            :model-value="settings.settings['safety.typedConfirmationForProduction']"
            :aria-describedby="describedBy"
            data-testid="safety.settings.typedConfirmation"
            @update:model-value="setTyped"
          />
        </template>
      </CommonSettingRow>
    </CommonCard>
  </section>
</template>

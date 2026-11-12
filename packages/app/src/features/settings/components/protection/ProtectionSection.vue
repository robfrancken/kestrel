<script setup lang="ts">
import type { SafetyLadder } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell, useShellInternal } from '#app/shell/use-shell';
import { useSetting } from '#app/features/settings/composables/setting';
import EnvironmentLadder from './EnvironmentLadder.vue';
import TeamFloors from './TeamFloors.vue';

// Settings → Protected environments (suite principles §4.2–§4.3): the user's safety ladder, Reset, a note that SQL
// follows each connection's safe mode, and — with labs.projects on and a Project active — that Project's team floors.
const shell = useShellInternal();
const ctx = useShell();
const { t } = useI18n();
const setting = useSetting('safety.ladder');
const ladder = computed(() => setting.value.value as SafetyLadder);
/** Reset's reason when it's off (UI clarity, pass 2); null while it's on. */
const resetBlocked = computed((): string | null =>
  setting.isDefault.value ? t('settings.protection.resetNone') : null,
);
const activeProject = computed(() =>
  shell.settings.settings['labs.projects'] ? shell.workspace.activeProject : null,
);

const change = (next: SafetyLadder): void => void setting.apply(next);
const openSafety = (): void => void ctx.commands.execute('settings.open', { section: 'safety' });
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="settings.protection" data-setting-key="safety.ladder">
    <p class="text-text-2 text-sm" data-testid="settings.protection.intro">
      {{ t('settings.protection.intro') }}
    </p>
    <EnvironmentLadder :ladder="ladder" @change="change" />
    <p
      v-if="setting.error.value"
      role="alert"
      class="text-danger text-xs"
      data-testid="settings.protection.error"
    >
      {{ setting.error.value }}
    </p>
    <div class="flex flex-wrap items-center gap-3">
      <CommonButton
        variant="ghost"
        :disabled-reason="resetBlocked"
        data-testid="settings.protection.reset"
        @click="setting.reset()"
        >{{ t('settings.protection.reset') }}</CommonButton
      >
      <span v-if="resetBlocked" class="text-text-2 text-xs" data-testid="settings.protection.resetBlocked">
        {{ resetBlocked }}
      </span>
    </div>
    <p class="text-text-2 text-xs" data-testid="settings.protection.sqlNote">
      {{ t('settings.protection.sqlNote') }}
      <CommonButton
        variant="link"
        class="h-auto p-0 text-xs"
        data-testid="settings.protection.openSafety"
        @click="openSafety()"
        >{{ t('settings.protection.openSafety') }}</CommonButton
      >
    </p>
    <TeamFloors v-if="activeProject" :project-id="activeProject.projectId" :ladder="ladder" />
  </div>
</template>

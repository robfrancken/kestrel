<script setup lang="ts">
import type { ServerBackup, ServerBackupDump } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { newerThan, restoreRequest } from '../composables/backups';
import { useChangesOff } from '../composables/changes-off';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';

// Restore one of a backup's dumps (WP 15.28): the Project environment whose Laravel app shows its maintenance page while
// it runs (filled in when the Server serves one), and, for a dump older than another of the backup's, the user's say
// that losing that one's changes too is what they want. Review changes plans the restore, and the change set's sheet
// shows its script whole before Apply asks at the destructive rung (typed on production). Nothing here runs anything.
const props = defineProps<{ backup: ServerBackup; dump: ServerBackupDump; beforeRestore: boolean }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const page = useServerPageStore();
const changes = useChangesStore();
const changesOff = useChangesOff();

const environments = computed(() => page.state?.environments ?? []);
const keyOf = (env: { projectId: string; environmentKey: string }): string =>
  `${env.projectId}/${env.environmentKey}`;
const chosen = shallowRef(environments.value.length === 1 ? keyOf(environments.value[0]!) : '');
const environment = computed(() => environments.value.find((env) => keyOf(env) === chosen.value) ?? null);
const newer = computed(() => newerThan(props.backup, props.dump));
const olderAnyway = shallowRef(false);

/** Why Review is off: no app chosen, or an older dump not confirmed; else the change sets' own reason. */
const reviewOff = computed(() =>
  environment.value === null
    ? t('deploy.server.backups.restore.chooseApp')
    : newer.value !== null && !olderAnyway.value
      ? t('deploy.server.backups.restore.confirmOlder')
      : changesOff.value,
);

async function review(): Promise<void> {
  if (environment.value === null || reviewOff.value !== null) return;
  await changes.reviewHere(
    restoreRequest(props.backup, props.dump, props.beforeRestore, environment.value, olderAnyway.value),
  );
}

const ROW = 'grid gap-1.5 sm:grid-cols-[9rem_minmax(0,20rem)] sm:items-start sm:gap-4';
</script>

<template>
  <form
    class="border-line grid gap-3 rounded-[var(--suite-radius-card)] border p-3"
    data-testid="deploy.server.backups.restore"
    @submit.prevent="review"
  >
    <h3 class="text-text text-sm font-medium">
      {{ t('deploy.server.backups.restore.title', { dump: dump.name }) }}
    </h3>
    <p class="text-text-2 text-xs" data-testid="deploy.server.backups.restore.intro">
      {{
        t('deploy.server.backups.restore.intro', {
          database: backup.database,
          time: formatDateTime(dump.at),
        })
      }}
    </p>
    <p
      v-if="environments.length === 0"
      class="text-text-2 text-sm"
      data-testid="deploy.server.backups.restore.noApps"
    >
      {{ t('deploy.server.backups.restore.noApps') }}
    </p>
    <div v-else :class="ROW">
      <CommonLabel for="deploy-restore-app" class="sm:pt-2">{{
        t('deploy.server.backups.restore.app')
      }}</CommonLabel>
      <div class="grid gap-1">
        <CommonNativeSelect
          id="deploy-restore-app"
          v-model="chosen"
          size="form"
          class="w-full"
          aria-describedby="deploy-restore-app-hint"
          data-testid="deploy.server.backups.restore.app"
        >
          <CommonNativeSelectOption value="" disabled>{{
            t('deploy.server.backups.restore.chooseApp')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption v-for="env in environments" :key="keyOf(env)" :value="keyOf(env)">{{
            t('deploy.server.environment', env)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <p id="deploy-restore-app-hint" class="text-text-3 text-xs">
          {{ t('deploy.server.backups.restore.appHint') }}
        </p>
      </div>
    </div>
    <div v-if="newer" class="grid gap-1.5" data-testid="deploy.server.backups.restore.older">
      <p class="text-text-2 text-xs">
        {{ t('deploy.server.backups.restore.newer', { dump: newer.name, time: formatDateTime(newer.at) }) }}
      </p>
      <span class="flex items-center gap-2">
        <CommonCheckbox
          id="deploy-restore-older"
          v-model="olderAnyway"
          data-testid="deploy.server.backups.restore.olderAnyway"
        />
        <CommonLabel for="deploy-restore-older" class="text-sm">{{
          t('deploy.server.backups.restore.olderAnyway')
        }}</CommonLabel>
      </span>
    </div>
    <div class="flex flex-wrap justify-end gap-2">
      <CommonButton
        type="button"
        size="sm"
        variant="secondary"
        data-testid="deploy.server.backups.restore.cancel"
        @click="emit('close')"
        >{{ t('deploy.server.backups.cancel') }}</CommonButton
      >
      <CommonButton
        type="submit"
        size="sm"
        :disabled-reason="reviewOff"
        data-testid="deploy.server.backups.restore.review"
        >{{ t('deploy.server.review') }}</CommonButton
      >
    </div>
  </form>
</template>

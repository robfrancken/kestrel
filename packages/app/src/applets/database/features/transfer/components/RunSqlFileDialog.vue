<script setup lang="ts">
import { toSuiteError, type SuiteError } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { submitConfirmed } from '../composables/confirm';
import { summarizeStatements } from '../composables/summary';
import { connectionTarget } from '../composables/target';
import { useJobsStore } from '../stores/jobs';
import { useTransferUiStore } from '../stores/ui';
import PathInput from './PathInput.vue';
import SafetyError from './SafetyError.vue';

// Run a SQL file of any size (WP 2.5 item 6). The core summarizes the file's statements; executionConfirm shows
// them, and the summary stays visible here while it asks. The job runs on in the jobs panel.
const ui = useTransferUiStore();
const jobs = useJobsStore();
const ctx = useShell();
const { t } = useI18n();

const target = computed(() =>
  ui.dialog?.kind === 'runSqlFile' ? connectionTarget(ui.dialog.connectionId) : null,
);
const path = shallowRef('');
const stopOnError = shallowRef(true);
const busy = shallowRef(false);
const error = shallowRef<SuiteError | null>(null);
const summary = shallowRef<string | null>(null);

watch(
  // A string key: the target object is rebuilt whenever the connections store changes, which is no reason to reset.
  () => `${ui.opened}:${target.value?.connectionId ?? ''}`,
  () => {
    path.value = '';
    stopOnError.value = true;
    busy.value = false;
    error.value = null;
    summary.value = null;
  },
  { immediate: true },
);

const FILTERS = [{ name: 'SQL', extensions: ['sql'] }];
// UI clarity: why Run is disabled, or null when it isn't (the dialog only shows with a target).
const startBlocked = computed(() => {
  if (path.value.trim() === '') return t('transfer.sqlFile.noFile');
  if (busy.value) return t('transfer.blocked.starting');
  return null;
});
const canStart = computed(() => target.value !== null && startBlocked.value === null);

async function start(): Promise<void> {
  const current = target.value;
  if (!current || !canStart.value) return;
  busy.value = true;
  error.value = null;
  summary.value = null;
  try {
    const params = {
      connectionId: current.connectionId,
      database: current.database,
      filePath: path.value.trim(),
      stopOnError: stopOnError.value,
    };
    const jobId = await submitConfirmed(
      ctx,
      'sqlFile',
      (confirmationToken) =>
        ctx.core.transfer.runSqlFile({ ...params, ...(confirmationToken ? { confirmationToken } : {}) }),
      (request) => (summary.value = summarizeStatements(request.statements, t)),
    );
    if (jobId !== null) {
      ui.close();
      await jobs.started(ctx.core);
    }
  } catch (e) {
    error.value = toSuiteError(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <CommonDialog :open="target !== null" @update:open="(open: boolean) => !open && ui.close()">
    <CommonDialogContent
      v-if="target"
      class="sm:max-w-xl max-h-[calc(100vh-2rem)] overflow-y-auto"
      data-testid="transfer.sqlFile.dialog"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('transfer.sqlFile.title') }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="transfer.sqlFile.target">{{
          target.database
            ? t('transfer.target.withDatabase', { connection: target.name, database: target.database })
            : t('transfer.target.connection', { connection: target.name })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid min-w-0 gap-4" @submit.prevent="start">
        <div class="grid gap-1">
          <CommonLabel for="transfer-sql-file-path">{{ t('transfer.sqlFile.file') }}</CommonLabel>
          <PathInput
            id="transfer-sql-file-path"
            v-model="path"
            test-id="transfer.sqlFile.path"
            mode="open"
            :title="t('transfer.sqlFile.title')"
            :filters="FILTERS"
          />
        </div>
        <div class="flex items-center gap-2">
          <CommonCheckbox
            id="transfer-sql-file-stop"
            v-model="stopOnError"
            data-testid="transfer.sqlFile.stopOnError"
          />
          <CommonLabel for="transfer-sql-file-stop">{{ t('transfer.sqlFile.stopOnError') }}</CommonLabel>
        </div>
        <p v-if="summary" class="text-sm [overflow-wrap:anywhere]" data-testid="transfer.sqlFile.summary">
          {{ summary }}
        </p>
        <SafetyError
          v-if="error"
          :error="error"
          test-id="transfer.sqlFile"
          :read-only-text="t('transfer.readOnly.sqlFile')"
        />
        <CommonDialogFooter>
          <p
            v-if="startBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="transfer.sqlFile.disabledReason"
          >
            {{ startBlocked }}
          </p>
          <CommonButton
            type="button"
            variant="secondary"
            data-testid="transfer.sqlFile.cancel"
            @click="ui.close()"
            >{{ t('transfer.cancel') }}</CommonButton
          >
          <CommonButton
            type="submit"
            variant="default"
            :disabled="!canStart"
            :disabled-reason="startBlocked"
            data-testid="transfer.sqlFile.start"
            >{{ t('transfer.sqlFile.start') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>

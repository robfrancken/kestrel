<script setup lang="ts">
import { toSuiteError, type BackupOptions, type SuiteError } from '@suite/contracts';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { backupExtension, defaultBackupOptions, tableList } from '../composables/backup-options';
import { connectionTarget } from '../composables/target';
import { backupTools, toolProblem, toolReady, useTools } from '../composables/tools';
import { useJobsStore } from '../stores/jobs';
import { useTransferUiStore } from '../stores/ui';
import PathInput from './PathInput.vue';
import ToolStatus from './ToolStatus.vue';

// Back up a database with the engine's own tool (pg_dump, mysqldump/mariadb-dump) or, for SQLite, the online backup
// API (WP 2.5 item 6). Options follow the engine; a missing tool says so and offers "Set path…".
const ui = useTransferUiStore();
const jobs = useJobsStore();
const ctx = useShell();
const { t } = useI18n();

const target = computed(() =>
  ui.dialog?.kind === 'backup' ? connectionTarget(ui.dialog.connectionId, ui.dialog.database) : null,
);
const engine = computed(() => target.value?.engine ?? null);
const tools = useTools(ctx, () => target.value?.connectionId ?? null);
const options = shallowRef<BackupOptions>(defaultBackupOptions());
const include = shallowRef('');
const exclude = shallowRef('');
const path = shallowRef('');
const busy = shallowRef(false);
const error = shallowRef<SuiteError | null>(null);

watch(
  // A string key: the target object is rebuilt whenever the connections store changes, which is no reason to reset.
  () => `${ui.opened}:${target.value?.connectionId ?? ''}`,
  () => {
    const id = target.value?.connectionId;
    options.value = defaultBackupOptions();
    include.value = '';
    exclude.value = '';
    path.value = '';
    busy.value = false;
    error.value = null;
    tools.tools.value = [];
    if (id) void tools.load();
  },
  { immediate: true },
);

const isPostgres = computed(() => engine.value === 'postgres');
const isMysql = computed(() => engine.value === 'mysql' || engine.value === 'mariadb');
const needed = computed(() => backupTools(engine.value));
const ready = computed(() => !tools.loading.value && toolReady(tools.tools.value, needed.value));
const defaultPath = computed(
  () =>
    `${target.value?.database ?? target.value?.name ?? 'backup'}.${backupExtension(engine.value, options.value.format)}`,
);
// UI clarity: why Back up is disabled, or null when it isn't (the dialog only shows with a target).
const startBlocked = computed(() => {
  if (path.value.trim() === '') return t('transfer.backup.noFile');
  if (tools.loading.value) return t('transfer.blocked.checkingTools');
  if (!ready.value) return t('transfer.blocked.toolNotReady', { name: needed.value.join(' / ') });
  if (busy.value) return t('transfer.blocked.starting');
  return null;
});
const canStart = computed(() => target.value !== null && startBlocked.value === null);

function set<K extends keyof BackupOptions>(key: K, value: BackupOptions[K]): void {
  const next = { ...options.value, [key]: value };
  // Schema only and data only exclude each other.
  if (key === 'schemaOnly' && value === true) next.dataOnly = false;
  if (key === 'dataOnly' && value === true) next.schemaOnly = false;
  options.value = next;
}

const format = computed({
  get: () => options.value.format,
  set: (v: string) => set('format', v === 'custom' ? 'custom' : 'plain'),
});

const POSTGRES_FLAGS = ['schemaOnly', 'dataOnly', 'noOwner', 'noPrivileges'] as const;
const MYSQL_FLAGS = ['singleTransaction', 'routines', 'triggers', 'events'] as const;

async function start(): Promise<void> {
  const current = target.value;
  if (!current || !canStart.value) return;
  busy.value = true;
  error.value = null;
  try {
    const sqlite = engine.value === 'sqlite';
    await ctx.core.transfer.backup({
      connectionId: current.connectionId,
      database: current.database,
      filePath: path.value.trim(),
      options: {
        ...options.value,
        includeTables: sqlite ? [] : tableList(include.value),
        excludeTables: sqlite ? [] : tableList(exclude.value),
      },
    });
    ui.close();
    await jobs.started(ctx.core);
  } catch (e) {
    error.value = toSuiteError(e);
  } finally {
    busy.value = false;
  }
}
const toolAlert = computed(() => {
  const problem = toolProblem(tools.tools.value, needed.value);
  return problem.kind === 'unsuitable'
    ? t('transfer.tools.unsuitable', { name: problem.name, note: problem.note })
    : t(problem.note ? 'transfer.tools.missingWithNote' : 'transfer.tools.missing', {
        name: needed.value.join(' / '),
        note: problem.note,
      });
});
</script>

<template>
  <CommonDialog :open="target !== null" @update:open="(open: boolean) => !open && ui.close()">
    <CommonDialogContent
      v-if="target"
      class="sm:max-w-xl max-h-[calc(100vh-2rem)] overflow-y-auto"
      data-testid="transfer.backup.dialog"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('transfer.backup.title') }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="transfer.backup.target">{{
          target.database
            ? t('transfer.target.withDatabase', { connection: target.name, database: target.database })
            : t('transfer.target.connection', { connection: target.name })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid min-w-0 gap-4" @submit.prevent="start">
        <ToolStatus
          v-if="tools.tools.value.length > 0"
          :tools="tools.tools.value"
          :needed="needed"
          @set-path="(name) => tools.setPath(name)"
        />
        <CommonAlert
          v-if="!ready && !tools.loading.value"
          variant="destructive"
          data-testid="transfer.backup.toolMissing"
        >
          <CommonAlertDescription>{{ toolAlert }}</CommonAlertDescription>
        </CommonAlert>
        <ErrorBlock
          v-if="tools.error.value"
          :error="tools.error.value"
          data-testid="transfer.backup.toolsError"
        />
        <div v-if="isPostgres" class="grid gap-1">
          <CommonLabel for="transfer-backup-format">{{ t('transfer.backup.format') }}</CommonLabel>
          <CommonNativeSelect
            id="transfer-backup-format"
            v-model="format"
            size="form"
            class="w-full"
            data-testid="transfer.backup.format"
          >
            <CommonNativeSelectOption value="plain">{{
              t('transfer.backup.plain')
            }}</CommonNativeSelectOption>
            <CommonNativeSelectOption value="custom">{{
              t('transfer.backup.custom')
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <div v-if="isPostgres || isMysql" class="grid grid-cols-2 gap-x-4 gap-y-2">
          <template v-if="isPostgres">
            <div v-for="flag in POSTGRES_FLAGS" :key="flag" class="flex items-center gap-2">
              <CommonCheckbox
                :id="`transfer-backup-${flag}`"
                :model-value="options[flag]"
                :data-testid="`transfer.backup.${flag}`"
                @update:model-value="(v) => set(flag, v === true)"
              />
              <CommonLabel :for="`transfer-backup-${flag}`">{{ t(`transfer.backup.${flag}`) }}</CommonLabel>
            </div>
          </template>
          <template v-else>
            <div v-for="flag in MYSQL_FLAGS" :key="flag" class="flex items-center gap-2">
              <CommonCheckbox
                :id="`transfer-backup-${flag}`"
                :model-value="options[flag]"
                :data-testid="`transfer.backup.${flag}`"
                @update:model-value="(v) => set(flag, v === true)"
              />
              <CommonLabel :for="`transfer-backup-${flag}`">{{ t(`transfer.backup.${flag}`) }}</CommonLabel>
            </div>
            <div class="flex items-center gap-2">
              <CommonCheckbox
                id="transfer-backup-no-data"
                :model-value="options.schemaOnly"
                data-testid="transfer.backup.noData"
                @update:model-value="(v) => set('schemaOnly', v === true)"
              />
              <CommonLabel for="transfer-backup-no-data">{{ t('transfer.backup.noData') }}</CommonLabel>
            </div>
          </template>
        </div>
        <div v-if="isPostgres || isMysql" class="grid grid-cols-2 gap-3">
          <div class="grid gap-1">
            <CommonLabel for="transfer-backup-include">{{ t('transfer.backup.include') }}</CommonLabel>
            <CommonInput
              id="transfer-backup-include"
              v-model="include"
              size="form"
              :placeholder="t('transfer.backup.tablesPlaceholder')"
              data-testid="transfer.backup.include"
            />
          </div>
          <div class="grid gap-1">
            <CommonLabel for="transfer-backup-exclude">{{ t('transfer.backup.exclude') }}</CommonLabel>
            <CommonInput
              id="transfer-backup-exclude"
              v-model="exclude"
              size="form"
              :placeholder="t('transfer.backup.tablesPlaceholder')"
              data-testid="transfer.backup.exclude"
            />
          </div>
        </div>
        <div class="grid gap-1">
          <CommonLabel for="transfer-backup-path">{{ t('transfer.backup.file') }}</CommonLabel>
          <PathInput
            id="transfer-backup-path"
            v-model="path"
            test-id="transfer.backup.path"
            mode="save"
            :title="t('transfer.backup.title')"
            :default-path="defaultPath"
          />
        </div>
        <ErrorBlock v-if="error" :error="error" data-testid="transfer.backup.error" />
        <CommonDialogFooter>
          <p
            v-if="startBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="transfer.backup.disabledReason"
          >
            {{ startBlocked }}
          </p>
          <CommonButton
            type="button"
            variant="secondary"
            data-testid="transfer.backup.cancel"
            @click="ui.close()"
            >{{ t('transfer.cancel') }}</CommonButton
          >
          <CommonButton
            type="submit"
            variant="default"
            :disabled="!canStart"
            :disabled-reason="startBlocked"
            data-testid="transfer.backup.start"
            >{{ t('transfer.backup.start') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>

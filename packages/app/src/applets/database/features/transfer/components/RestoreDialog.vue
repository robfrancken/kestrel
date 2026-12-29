<script setup lang="ts">
import { toSuiteError, type SuiteError, type RestoreOptions } from '@suite/contracts';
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
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonRadioGroup,
  CommonRadioGroupItem,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { defaultRestoreOptions, isPlainSql } from '../composables/backup-options';
import { submitConfirmed } from '../composables/confirm';
import { isOpen, withConnectionClosed } from '../composables/sqlite-replace';
import { connectionTarget } from '../composables/target';
import { restoreTools, toolProblem, toolReady, useTools } from '../composables/tools';
import { useJobsStore } from '../stores/jobs';
import { useTransferUiStore } from '../stores/ui';
import PathInput from './PathInput.vue';
import SafetyError from './SafetyError.vue';
import ToolStatus from './ToolStatus.vue';

// Restore a backup into the connection (WP 2.5 item 6). Writes go through the safety gate (origin `restore`, or
// `sqlFile` when the user runs a plain dump with the SQL-file runner). SQLite opens the backup as a new connection,
// or replaces the database file after a destructive confirmation, closing an open connection first and reopening it
// when the job finishes.
const ui = useTransferUiStore();
const jobs = useJobsStore();
const ctx = useShell();
const { t } = useI18n();

const target = computed(() =>
  ui.dialog?.kind === 'restore' ? connectionTarget(ui.dialog.connectionId, ui.dialog.database) : null,
);
const engine = computed(() => target.value?.engine ?? null);
const sqlite = computed(() => engine.value === 'sqlite');
const tools = useTools(ctx, () => target.value?.connectionId ?? null);
const options = shallowRef<RestoreOptions>(defaultRestoreOptions());
const method = shallowRef<'tool' | 'runner'>('tool');
const sqliteMode = shallowRef<'open' | 'replace'>('open');
const path = shallowRef('');
const busy = shallowRef(false);
const error = shallowRef<SuiteError | null>(null);
/** The core refused to replace a SQLite file an open session uses (INVALID_INPUT). */
const inUse = shallowRef(false);

watch(
  // A string key: the target object is rebuilt whenever the connections store changes, which is no reason to reset.
  () => `${ui.opened}:${target.value?.connectionId ?? ''}`,
  () => {
    const id = target.value?.connectionId;
    options.value = defaultRestoreOptions();
    method.value = 'tool';
    sqliteMode.value = 'open';
    path.value = '';
    busy.value = false;
    error.value = null;
    inUse.value = false;
    tools.tools.value = [];
    if (id) void tools.load();
  },
  { immediate: true },
);

const plain = computed(() => isPlainSql(path.value));
// The SQL-file runner reads plain dumps only; custom archives need pg_restore.
const usesRunner = computed(() => !sqlite.value && plain.value && method.value === 'runner');
const needed = computed(() =>
  sqlite.value || usesRunner.value ? [] : restoreTools(engine.value, plain.value),
);
const ready = computed(() => !tools.loading.value && toolReady(tools.tools.value, needed.value));
// UI clarity: why Restore is disabled, or null when it isn't (the dialog only shows with a target).
const startBlocked = computed(() => {
  if (path.value.trim() === '') return t('transfer.restore.noFile');
  if (tools.loading.value) return t('transfer.blocked.checkingTools');
  if (!ready.value) return t('transfer.blocked.toolNotReady', { name: needed.value.join(' / ') });
  if (busy.value) return t('transfer.blocked.starting');
  return null;
});
const canStart = computed(() => target.value !== null && startBlocked.value === null);

const methodChoice = computed({
  get: () => method.value,
  set: (v: string) => (method.value = v === 'runner' ? 'runner' : 'tool'),
});
const sqliteChoice = computed({
  get: () => sqliteMode.value,
  set: (v: string) => (sqliteMode.value = v === 'replace' ? 'replace' : 'open'),
});

const FLAGS = computed(() =>
  engine.value === 'postgres'
    ? (['clean', 'createDatabase', 'stopOnError'] as const)
    : (['stopOnError'] as const),
);

type Flag = (typeof FLAGS.value)[number];
// Why a flag can't apply, or null: pg_restore drops objects, psql can't, and the SQL-file runner only runs the file.
function whyOff(flag: Flag): string | null {
  if (flag === 'clean' && plain.value) return t('transfer.restore.why.customOnly');
  if (flag === 'createDatabase' && usesRunner.value) return t('transfer.restore.why.runner');
  return null;
}
// What is sent and shown: a flag that can't apply is off, even when it was ticked before it was disabled. The core
// picks pg_restore by the file's content, not its name, so a ticked drop could still run on a custom archive named .sql.
const sent = computed<RestoreOptions>(() => ({
  ...options.value,
  clean: options.value.clean && whyOff('clean') === null,
  createDatabase: options.value.createDatabase && whyOff('createDatabase') === null,
}));
function flagLabel(flag: Flag): string {
  const database = target.value?.database;
  if (flag === 'stopOnError' || !database) return t(`transfer.restore.${flag}`);
  return t(`transfer.restore.${flag}In`, { database });
}
const flagNote = (flag: Flag): string | null =>
  whyOff(flag) ?? (flag === 'createDatabase' ? t('transfer.restore.createNote') : null);

function openInstead(): void {
  inUse.value = false;
  sqliteMode.value = 'open';
}

function set<K extends keyof RestoreOptions>(key: K, value: RestoreOptions[K]): void {
  options.value = { ...options.value, [key]: value };
}

const summary = computed(() => {
  const current = target.value;
  if (!current || !path.value.trim()) return null;
  if (sqlite.value && sqliteMode.value === 'open')
    return t('transfer.restore.openSummary', { file: path.value.trim() });
  return t('transfer.restore.summary', {
    file: path.value.trim(),
    connection: current.name,
    database: current.database ?? current.name,
  });
});

async function run(): Promise<boolean> {
  const current = target.value;
  if (!current) return false;
  const filePath = path.value.trim();
  if (sqlite.value && sqliteMode.value === 'open') {
    await ctx.commands.execute('connections.quickConnect', { url: filePath });
    return true;
  }
  if (sqlite.value) {
    const message = isOpen(current.connectionId)
      ? 'transfer.restore.replaceOpenMessage'
      : 'transfer.restore.replaceMessage';
    const replace = await ctx.dialogs.confirm({
      title: t('transfer.restore.replaceTitle'),
      message: t(message, { connection: current.name, file: filePath }),
      confirmLabel: t('transfer.restore.replaceConfirm'),
      destructive: true,
    });
    if (!replace) return false;
  }
  const base = { connectionId: current.connectionId, database: current.database, filePath };
  const token = (confirmationToken?: string): { confirmationToken?: string } =>
    confirmationToken ? { confirmationToken } : {};
  const jobId = usesRunner.value
    ? await submitConfirmed(ctx, 'sqlFile', (c) =>
        ctx.core.transfer.runSqlFile({ ...base, stopOnError: sent.value.stopOnError, ...token(c) }),
      )
    : sqlite.value
      ? await withConnectionClosed(ctx, current.connectionId, () =>
          submitConfirmed(ctx, 'restore', (c) =>
            ctx.core.transfer.restore({ ...base, options: sent.value, ...token(c) }),
          ),
        )
      : await submitConfirmed(ctx, 'restore', (c) =>
          ctx.core.transfer.restore({ ...base, options: sent.value, ...token(c) }),
        );
  if (jobId === null) return false;
  await jobs.started(ctx.core);
  return true;
}

async function start(): Promise<void> {
  if (!canStart.value) return;
  busy.value = true;
  error.value = null;
  inUse.value = false;
  try {
    if (await run()) ui.close();
  } catch (e) {
    const failure = toSuiteError(e);
    if (sqlite.value && sqliteMode.value === 'replace' && failure.code === 'INVALID_INPUT')
      inUse.value = true;
    else error.value = failure;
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
      data-testid="transfer.restore.dialog"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('transfer.restore.title') }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="transfer.restore.target">{{
          target.database
            ? t('transfer.target.withDatabase', { connection: target.name, database: target.database })
            : t('transfer.target.connection', { connection: target.name })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid min-w-0 gap-4" @submit.prevent="start">
        <div class="grid gap-1">
          <CommonLabel for="transfer-restore-path">{{ t('transfer.restore.file') }}</CommonLabel>
          <PathInput
            id="transfer-restore-path"
            v-model="path"
            test-id="transfer.restore.path"
            mode="open"
            :title="t('transfer.restore.title')"
            :grant="sqlite ? 'database' : true"
          />
        </div>
        <CommonRadioGroup v-if="sqlite" v-model="sqliteChoice" class="grid gap-2">
          <div class="flex items-center gap-2">
            <CommonRadioGroupItem
              id="transfer-restore-open"
              value="open"
              data-testid="transfer.restore.sqlite.open"
            />
            <CommonLabel for="transfer-restore-open">{{ t('transfer.restore.sqliteOpen') }}</CommonLabel>
          </div>
          <div class="flex items-center gap-2">
            <CommonRadioGroupItem
              id="transfer-restore-replace"
              value="replace"
              data-testid="transfer.restore.sqlite.replace"
            />
            <CommonLabel for="transfer-restore-replace">{{
              t('transfer.restore.sqliteReplace')
            }}</CommonLabel>
          </div>
        </CommonRadioGroup>
        <template v-else>
          <div v-if="plain" class="grid gap-1">
            <CommonLabel for="transfer-restore-method">{{ t('transfer.restore.method') }}</CommonLabel>
            <CommonNativeSelect
              id="transfer-restore-method"
              v-model="methodChoice"
              size="form"
              class="w-full"
              data-testid="transfer.restore.method"
            >
              <CommonNativeSelectOption value="tool">{{
                t('transfer.restore.methodTool', { tool: restoreTools(engine, true).join(' / ') })
              }}</CommonNativeSelectOption>
              <CommonNativeSelectOption value="runner">{{
                t('transfer.restore.methodRunner')
              }}</CommonNativeSelectOption>
            </CommonNativeSelect>
          </div>
          <div class="grid grid-cols-2 gap-x-4 gap-y-2">
            <div v-for="flag in FLAGS" :key="flag" class="grid content-start gap-0.5">
              <div class="flex items-center gap-2">
                <CommonCheckbox
                  :id="`transfer-restore-${flag}`"
                  :model-value="sent[flag]"
                  :disabled="whyOff(flag) !== null"
                  :aria-describedby="flagNote(flag) ? `transfer-restore-${flag}-note` : undefined"
                  :data-testid="`transfer.restore.${flag}`"
                  @update:model-value="(v) => set(flag, v === true)"
                />
                <CommonLabel
                  :for="`transfer-restore-${flag}`"
                  :data-testid="`transfer.restore.${flag}.label`"
                  >{{ flagLabel(flag) }}</CommonLabel
                >
              </div>
              <p
                v-if="flagNote(flag)"
                :id="`transfer-restore-${flag}-note`"
                class="text-muted-foreground pl-6 text-xs"
                :data-testid="`transfer.restore.${flag}.note`"
              >
                {{ flagNote(flag) }}
              </p>
            </div>
          </div>
          <ToolStatus
            v-if="tools.tools.value.length > 0"
            :tools="tools.tools.value"
            :needed="needed"
            @set-path="(name) => tools.setPath(name)"
          />
          <CommonAlert
            v-if="!ready && !tools.loading.value"
            variant="destructive"
            data-testid="transfer.restore.toolMissing"
          >
            <CommonAlertDescription>{{ toolAlert }}</CommonAlertDescription>
          </CommonAlert>
          <ErrorBlock
            v-if="tools.error.value"
            :error="tools.error.value"
            data-testid="transfer.restore.toolsError"
          />
        </template>
        <p v-if="summary" class="text-sm [overflow-wrap:anywhere]" data-testid="transfer.restore.summary">
          {{ summary }}
        </p>
        <CommonAlert v-if="inUse" variant="destructive" data-testid="transfer.restore.sqliteInUse">
          <CommonAlertDescription class="grid gap-2">
            <span>{{ t('transfer.restore.sqliteInUse') }}</span>
            <CommonButton
              type="button"
              size="sm"
              variant="outline"
              class="justify-self-start"
              data-testid="transfer.restore.sqliteInUse.openInstead"
              @click="openInstead"
              >{{ t('transfer.restore.sqliteOpen') }}</CommonButton
            >
          </CommonAlertDescription>
        </CommonAlert>
        <SafetyError
          v-if="error"
          :error="error"
          test-id="transfer.restore"
          :read-only-text="t('transfer.readOnly.restore')"
        />
        <CommonDialogFooter>
          <p
            v-if="startBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="transfer.restore.disabledReason"
          >
            {{ startBlocked }}
          </p>
          <CommonButton
            type="button"
            variant="secondary"
            data-testid="transfer.restore.cancel"
            @click="ui.close()"
            >{{ t('transfer.cancel') }}</CommonButton
          >
          <CommonButton
            type="submit"
            variant="default"
            :disabled="!canStart"
            :disabled-reason="startBlocked"
            data-testid="transfer.restore.start"
            >{{
              sqlite && sqliteChoice === 'open'
                ? t('transfer.restore.openStart')
                : t('transfer.restore.start')
            }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>

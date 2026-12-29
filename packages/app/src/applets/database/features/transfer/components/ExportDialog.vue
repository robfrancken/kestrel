<script setup lang="ts">
import { toSuiteError, type ExportFormat, type ExportSource, type SuiteError } from '@suite/contracts';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonMetaLine,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { Braces, Database, Download, List, Sheet } from '@lucide/vue';
import { computed, nextTick, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { defaultState, FORMATS, optionsFor, type ExportState } from '../composables/export-options';
import { baseName, defaultFileName, describeSource, EXTENSIONS } from '../composables/source';
import { useJobsStore } from '../stores/jobs';
import { useTransferUiStore } from '../stores/ui';
import DelimitedOptions from './format-options/DelimitedOptions.vue';
import JsonOptions from './format-options/JsonOptions.vue';
import SqlOptions from './format-options/SqlOptions.vue';
import PathInput from './PathInput.vue';

// The export dialog (WP 2.5 item 6): source summary, format, options per format and where to save. Starting hands
// the job to the jobs store and closes; the job runs on in the jobs panel.
const ui = useTransferUiStore();
const jobs = useJobsStore();
const ctx = useShell();
const { t } = useI18n();

const source = computed<ExportSource | null>(() => (ui.dialog?.kind === 'export' ? ui.dialog.source : null));
/** A query result with commits laid over it: the core exports its stored rows, from before them. */
const committed = computed(() => ui.dialog?.kind === 'export' && ui.dialog.committed === true);
const format = shallowRef<ExportFormat>('csv');
const state = shallowRef<ExportState>(defaultState('export'));
const path = shallowRef('');
const busy = shallowRef(false);
const error = shallowRef<SuiteError | null>(null);
/**
 * The dialog opens with the chosen card focused, and from the keyboard that focus would show its tooltip, so Escape
 * would close the tooltip rather than the dialog. The tooltips wait until the user moves in the group.
 */
const quietTooltips = shallowRef(true);

watch(
  () => [source.value, ui.opened] as const,
  ([next]) => {
    if (!next) return;
    format.value = 'csv';
    // Several tables each insert into their own name (#80).
    state.value = defaultState(next.kind === 'tables' ? '' : baseName(next));
    path.value = '';
    busy.value = false;
    error.value = null;
    quietTooltips.value = true;
  },
  { immediate: true },
);

const several = computed(() => source.value?.kind === 'tables');
/**
 * Each format's pick (UI-27, board NebExport): an icon over its short name, in a radio group the arrows move through,
 * drawn as Add a database's engine cards are (white, a hairline edge, the chosen one with the accent ring); the longer
 * description is the card's tooltip.
 */
const FORMAT_ICONS = { csv: Sheet, tsv: Sheet, json: Braces, ndjson: List, sql: Database } as const;
function onFormatKey(event: KeyboardEvent, index: number): void {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
  if (step === 0) return;
  event.preventDefault();
  const next = FORMATS[(index + step + FORMATS.length) % FORMATS.length];
  if (next === undefined) return;
  formatChoice.value = next;
  void nextTick(() =>
    document.querySelector<HTMLElement>(`[data-testid="transfer.export.format.${next}"]`)?.focus(),
  );
}
const summary = computed(() => (source.value ? describeSource(source.value, t) : []));
const filters = computed(() => [
  { name: format.value.toUpperCase(), extensions: [EXTENSIONS[format.value]] },
]);

function setFormat(next: ExportFormat): void {
  const delimited = state.value.delimited;
  // TSV means tab-separated; switching back to CSV restores the comma.
  if (next === 'tsv' && delimited.delimiter === ',') {
    state.value = { ...state.value, delimited: { ...delimited, delimiter: '\t' } };
  } else if (next === 'csv' && delimited.delimiter === '\t') {
    state.value = { ...state.value, delimited: { ...delimited, delimiter: ',' } };
  }
  format.value = next;
}

const formatChoice = computed({
  get: () => format.value,
  set: (next: string) => setFormat(FORMATS.find((f) => f === next) ?? 'csv'),
});

// UI clarity: why Export is disabled, or null when it isn't (the dialog only shows with a source).
const startBlocked = computed(() => {
  if (path.value.trim() === '')
    return t(several.value ? 'transfer.export.noDirectory' : 'transfer.export.noFile');
  if (busy.value) return t('transfer.blocked.starting');
  return null;
});
const canStart = computed(() => source.value !== null && startBlocked.value === null);

async function start(): Promise<void> {
  const current = source.value;
  if (!current || !canStart.value) return;
  busy.value = true;
  error.value = null;
  try {
    await ctx.core.transfer.export({
      // The source sits in the store's reactive state; a proxy can't cross the message port (#79).
      source: JSON.parse(JSON.stringify(current)) as ExportSource,
      format: format.value,
      options: optionsFor(format.value, state.value),
      filePath: path.value.trim(),
    });
    ui.close();
    await jobs.started(ctx.core);
  } catch (e) {
    error.value = toSuiteError(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <CommonDialog :open="source !== null" @update:open="(open: boolean) => !open && ui.close()">
    <CommonDialogContent v-if="source" class="sm:max-w-xl" data-testid="transfer.export.dialog">
      <CommonDialogHeader>
        <div class="flex min-w-0 flex-col gap-1.5">
          <CommonDialogTitle>{{ t('transfer.export.title') }}</CommonDialogTitle>
          <!-- What it exports, in words; its SQL, when it has some, in mono (calm-UI pass: no chips in a header). -->
          <CommonDialogDescription as="div" data-testid="transfer.export.source">
            <CommonMetaLine>
              <span
                v-for="(line, i) in summary"
                :key="i"
                class="max-w-full truncate"
                :class="{ 'font-mono text-xs': i > 0 }"
                >{{ line }}</span
              >
            </CommonMetaLine>
          </CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <form class="grid gap-4" @submit.prevent="start">
        <CommonTooltipProvider :delay-duration="400">
          <div
            role="radiogroup"
            :aria-label="t('transfer.export.format')"
            class="grid grid-cols-5 gap-2"
            data-testid="transfer.export.format"
            @keydown.capture="quietTooltips = false"
            @pointermove="quietTooltips = false"
          >
            <!-- On hover and keyboard focus only: not when the dialog opens with the chosen card focused (quietTooltips). -->
            <CommonTooltip
              v-for="(f, index) in FORMATS"
              :key="f"
              ignore-non-keyboard-focus
              :disabled="quietTooltips"
            >
              <CommonTooltipTrigger as-child>
                <CommonButton
                  type="button"
                  role="radio"
                  variant="ghost"
                  :aria-checked="formatChoice === f"
                  :tabindex="formatChoice === f ? 0 : -1"
                  class="bg-background border-line hover:border-line-strong focus-visible:ring-ring/50 aria-checked:ring-accent-strong dark:bg-card h-auto min-w-0 flex-col gap-1.5 rounded-[12px] border px-2 py-3 text-[13px] font-medium transition-colors outline-none hover:bg-background focus-visible:ring-3 aria-checked:border-transparent aria-checked:ring-2 dark:hover:bg-card"
                  :data-testid="`transfer.export.format.${f}`"
                  @click="formatChoice = f"
                  @keydown="onFormatKey($event, index)"
                >
                  <component :is="FORMAT_ICONS[f]" class="text-text-2 size-4" aria-hidden="true" />
                  {{ t(`transfer.format.${f}`) }}
                </CommonButton>
              </CommonTooltipTrigger>
              <CommonTooltipContent :data-testid="`transfer.export.format.${f}.help`">{{
                t(`transfer.formatHelp.${f}`)
              }}</CommonTooltipContent>
            </CommonTooltip>
          </div>
        </CommonTooltipProvider>
        <DelimitedOptions
          v-if="format === 'csv' || format === 'tsv'"
          :model-value="state.delimited"
          @update:model-value="(v) => (state = { ...state, delimited: v })"
        />
        <JsonOptions
          v-else-if="format === 'json'"
          :model-value="state.json"
          @update:model-value="(v) => (state = { ...state, json: v })"
        />
        <SqlOptions
          v-else-if="format === 'sql'"
          :table-name="!several"
          :model-value="state.sql"
          @update:model-value="(v) => (state = { ...state, sql: v })"
        />
        <p v-else class="text-sm text-muted-foreground" data-testid="transfer.export.ndjson.none">
          {{ t('transfer.export.ndjson') }}
        </p>
        <div class="grid gap-1">
          <CommonLabel for="transfer-export-path">{{
            several ? t('transfer.export.directory') : t('transfer.export.file')
          }}</CommonLabel>
          <PathInput
            id="transfer-export-path"
            v-model="path"
            test-id="transfer.export.path"
            :mode="several ? 'directory' : 'save'"
            :title="t('transfer.export.title')"
            :default-path="defaultFileName(source, format)"
            :filters="filters"
          />
        </div>
        <ErrorBlock v-if="error" :error="error" data-testid="transfer.export.error" />
        <CommonAlert v-if="committed" data-testid="transfer.export.committed">
          <CommonAlertDescription>{{ t('transfer.export.committed') }}</CommonAlertDescription>
        </CommonAlert>
        <CommonDialogFooter>
          <p
            v-if="startBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="transfer.export.disabledReason"
          >
            {{ startBlocked }}
          </p>
          <CommonButton
            type="button"
            variant="secondary"
            data-testid="transfer.export.cancel"
            @click="ui.close()"
            >{{ t('transfer.cancel') }}</CommonButton
          >
          <CommonButton
            type="submit"
            variant="default"
            :disabled="!canStart"
            :disabled-reason="startBlocked"
            data-testid="transfer.export.start"
            ><Download aria-hidden="true" />{{ t('transfer.export.start') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>

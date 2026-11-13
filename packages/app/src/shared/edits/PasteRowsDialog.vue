<script setup lang="ts">
import { parseClipboard } from '@suite/grid';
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
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { TriangleAlert } from '@lucide/vue';
import { computed, shallowRef, useTemplateRef, watch } from 'vue';

import { addableRows, planPaste, remap, type PastePlan, type PasteRowsLabels } from './paste-rows';
import type { EditColumn } from './store';

// "Paste as new rows" (database 1.x §4.1, DATA-15): the clipboard's columns, where each goes (by header name, or by
// position), a preview of the first rows with the cells that don't parse marked, and Add. Enter accepts, so ⇧⌘V,
// Enter is the fast path. The owner reads the clipboard, stages the emitted plan (stagePaste) and localizes the
// labels, as for ReviewDialog.
const props = defineProps<{
  open: boolean;
  /** The clipboard text. */
  text: string;
  /** The grid's visible columns, in display order. */
  visible: readonly EditColumn[];
  table: string;
  labels: PasteRowsLabels;
}>();
const emit = defineEmits<{ add: [plan: Extract<PastePlan, { status: 'ready' }>]; cancel: [] }>();

const PREVIEW_ROWS = 5;
const ERRORS_SHOWN = 5;

const matrix = computed(() => parseClipboard(props.text).matrix);
const plan = shallowRef<PastePlan>({ status: 'empty' });
watch(
  () => [props.open, matrix.value, props.visible] as const,
  ([open]) => {
    if (open) plan.value = planPaste(matrix.value, props.visible);
  },
  { immediate: true },
);

const ready = computed(() => (plan.value.status === 'ready' ? plan.value : null));
const count = computed(() =>
  plan.value.status === 'ready'
    ? plan.value.rows.length
    : plan.value.status === 'tooMany'
      ? plan.value.rows
      : 0,
);
const addable = computed(() => (ready.value ? addableRows(ready.value).length : 0));
const byKey = computed(() => new Map(props.visible.map((c) => [c.key, c])));
/** The columns a select offers: an insert can't set a generated column. */
const insertable = computed(() => props.visible.filter((c) => c.editable !== false));
const nameOf = (key: string | null): string => (key === null ? '' : (byKey.value.get(key)?.name ?? key));
const mapped = computed(() => ready.value?.columns.filter((m) => m.target !== null) ?? []);
const previewRows = computed(() => ready.value?.rows.slice(0, PREVIEW_ROWS) ?? []);
/** Clipboard line numbers count the header line, as the user sees the copied text. */
const lineOf = (row: number): number => row + 1 + (ready.value?.header ? 1 : 0);
const errorRows = computed(() =>
  (ready.value?.rows ?? []).flatMap((row, i) => (row.errors.length > 0 ? [{ row, line: lineOf(i) }] : [])),
);
const errorLines = computed(() =>
  errorRows.value
    .slice(0, ERRORS_SHOWN)
    .flatMap(({ row, line }) => row.errors.map((e) => props.labels.error(line, nameOf(e.column), e.code))),
);

function setHeader(on: boolean): void {
  plan.value = planPaste(matrix.value, props.visible, on);
}

function setTarget(index: number, value: string): void {
  if (ready.value) plan.value = remap(ready.value, index, value === '' ? null : value);
}

function invalid(row: (typeof previewRows.value)[number], key: string | null): boolean {
  return row.errors.some((e) => e.column === key);
}

function accept(): void {
  if (ready.value && addable.value > 0) emit('add', ready.value);
}

/** Enter accepts from anywhere but a button, which Enter clicks itself. */
function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target instanceof Element && event.target.closest('button')) return;
  event.preventDefault();
  accept();
}

const addButton = useTemplateRef<{ $el: HTMLElement }>('add');
/** Add is the default button: focus starts on it. */
function onOpenFocus(event: Event): void {
  const el = addButton.value?.$el;
  if (!el) return;
  event.preventDefault();
  el.focus();
}
</script>

<template>
  <CommonDialog :open="open" @update:open="(value: boolean) => !value && emit('cancel')">
    <CommonDialogContent
      class="flex max-h-[85vh] flex-col gap-3 sm:max-w-2xl"
      data-testid="edits.pasteRows"
      @open-auto-focus="onOpenFocus"
      @keydown="onKeydown"
    >
      <CommonDialogHeader>
        <CommonDialogTitle data-testid="edits.pasteRows.title">{{
          labels.title(count, table)
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{ labels.description }}</CommonDialogDescription>
      </CommonDialogHeader>

      <CommonAlert v-if="plan.status === 'tooMany'" data-testid="edits.pasteRows.tooMany">
        <TriangleAlert class="size-4" aria-hidden="true" />
        <CommonAlertDescription>{{ labels.tooMany(plan.rows) }}</CommonAlertDescription>
      </CommonAlert>
      <p v-else-if="plan.status === 'empty'" class="text-text-2 text-sm" data-testid="edits.pasteRows.empty">
        {{ labels.empty }}
      </p>

      <template v-if="ready">
        <div class="flex items-center gap-2 text-sm">
          <CommonCheckbox
            id="edits-paste-rows-header"
            :model-value="ready.header"
            data-testid="edits.pasteRows.header"
            @update:model-value="(on) => setHeader(on === true)"
          />
          <CommonLabel for="edits-paste-rows-header">{{ labels.header }}</CommonLabel>
        </div>

        <div class="min-h-0 overflow-auto" data-testid="edits.pasteRows.mapping">
          <div class="text-text-2 grid grid-cols-2 gap-x-3 gap-y-1 pb-1 text-xs font-medium">
            <span>{{ labels.clipboardColumn }}</span>
            <span>{{ labels.column }}</span>
          </div>
          <div
            v-for="mapping in ready.columns"
            :key="mapping.index"
            class="grid grid-cols-2 items-center gap-x-3 gap-y-1 py-0.5 text-sm"
          >
            <span class="truncate font-mono text-xs" :title="mapping.heading ?? undefined">
              {{ mapping.heading || labels.unnamed(mapping.index + 1) }}
            </span>
            <div class="flex min-w-0 flex-col gap-0.5">
              <CommonNativeSelect
                :model-value="mapping.target ?? ''"
                class="h-7 w-full"
                :aria-label="`${labels.column}: ${mapping.heading || labels.unnamed(mapping.index + 1)}`"
                :data-testid="`edits.pasteRows.map.${mapping.index}`"
                @change="(e: Event) => setTarget(mapping.index, (e.target as HTMLSelectElement).value)"
              >
                <CommonNativeSelectOption value="">{{ labels.skip }}</CommonNativeSelectOption>
                <CommonNativeSelectOption v-for="column in insertable" :key="column.key" :value="column.key">
                  {{ column.name }}
                </CommonNativeSelectOption>
              </CommonNativeSelect>
              <span
                v-if="mapping.databaseFills"
                class="text-text-2 text-xs"
                :data-testid="`edits.pasteRows.fills.${mapping.index}`"
              >
                {{ labels.databaseFills(nameOf(mapping.target ?? mapping.match)) }}
              </span>
            </div>
          </div>
        </div>

        <div v-if="mapped.length > 0" class="grid gap-1">
          <p class="text-text-2 text-xs font-medium">{{ labels.preview }}</p>
          <div
            role="region"
            tabindex="0"
            :aria-label="labels.preview"
            class="max-h-48 overflow-auto rounded-md border"
            data-testid="edits.pasteRows.preview"
          >
            <CommonTable class="text-xs">
              <CommonTableHeader>
                <CommonTableRow>
                  <CommonTableHead v-for="m in mapped" :key="m.index">{{ nameOf(m.target) }}</CommonTableHead>
                </CommonTableRow>
              </CommonTableHeader>
              <CommonTableBody>
                <CommonTableRow v-for="(row, r) in previewRows" :key="r">
                  <CommonTableCell v-for="m in mapped" :key="m.index" class="font-mono">
                    <span v-if="invalid(row, m.target)" class="text-danger inline-flex items-center gap-1">
                      <TriangleAlert class="size-3" aria-hidden="true" />
                      {{ row.cells[m.index] }}
                      <span class="sr-only">{{ labels.invalid }}</span>
                    </span>
                    <template v-else>{{ row.cells[m.index] ?? '' }}</template>
                  </CommonTableCell>
                </CommonTableRow>
              </CommonTableBody>
            </CommonTable>
          </div>
        </div>

        <div v-if="errorRows.length > 0" class="text-sm" data-testid="edits.pasteRows.errors">
          <p class="font-medium">{{ labels.errors(errorRows.length) }}</p>
          <ul class="text-text-2 list-disc pl-5 text-xs">
            <li v-for="(line, i) in errorLines" :key="i">{{ line }}</li>
          </ul>
        </div>
        <p v-if="ready.short > 0" class="text-text-2 text-xs" data-testid="edits.pasteRows.short">
          {{ labels.short(ready.short) }}
        </p>
      </template>

      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="edits.pasteRows.cancel" @click="emit('cancel')">
          {{ labels.cancel }}
        </CommonButton>
        <CommonButton
          v-if="ready"
          ref="add"
          :disabled="addable === 0"
          data-testid="edits.pasteRows.add"
          @click="accept"
        >
          {{ labels.add(addable) }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

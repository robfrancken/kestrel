<script setup lang="ts">
import { isSuiteError, type CellValue, type EditValue } from '@suite/contracts';
import type { GridColumn } from '@suite/grid';
import { CommonButton, CommonCheckbox, CommonLabel } from '@suite/ui-kit';
import { computed, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { parseCellText } from '#app/shared/edits';
import { otherKeys } from '#app/shared/foreign-keys';
import { useShell } from '#app/shell/use-shell';
import type { ActiveRow } from '#app/shell/types';
import BinaryViewer from './editors/BinaryViewer.vue';
import ChoiceEditor from './editors/ChoiceEditor.vue';
import FkPickButton from './FkPickButton.vue';
import JsonEditor from './editors/JsonEditor.vue';
import TextEditor from './editors/TextEditor.vue';

// One column of the active row (WP 2.2 item 9): name, type, a NULL toggle, Set DEFAULT and an editor for the kind.
// Large values load in full through results.cell; binary saves to a file through results.saveCell. Edits go to
// setValue; a foreign-key field also gets Pick… when the row's owner offers a lookup (database 1.x §3.1). In bulk
// mode (`row.bulk`, §4.1) the field shows the value the selected rows share or "(multiple values)", is read-only for
// a unique column, and stages a committed value on every row with `bulk.setValues`; an edit begun before the
// selection changed is discarded instead (§4.5).
const props = defineProps<{ row: ActiveRow; column: GridColumn; index: number }>();
const shell = useShell();
const { t } = useI18n();

const bulk = computed(() => props.row.bulk ?? null);
const shared = computed(() => bulk.value?.valueOf(props.column.key) ?? null);
/** The selected rows don't all have the same value. */
const mixed = computed(() => shared.value?.same === false);
const unique = computed(() => bulk.value?.blocked(props.column.key) === 'unique');
const overLimit = computed(() => (bulk.value?.skipped.overLimit ?? 0) > 0);

const testId = computed(() => `rowDetail.field.${props.column.key}`);
/** The full value, after "Load full value". */
const loaded = shallowRef<CellValue | null>(null);
watch(
  () =>
    [
      props.row.resultId,
      props.row.rowIndex,
      props.row.stored?.resultId,
      props.row.stored?.row,
      props.column.key,
    ] as const,
  () => (loaded.value = null),
);
const value = computed<CellValue>(() => {
  if (loaded.value) return loaded.value;
  const rows = shared.value;
  if (rows) return rows.same ? rows.value : null;
  return props.row.values[props.index] ?? null;
});
const large = computed(() => {
  const v = value.value;
  return typeof v === 'object' && v !== null && v.$t === 'large' ? v : null;
});
const editable = computed(() => {
  if (props.column.editable === false) return false;
  const rows = bulk.value;
  // Rows marked for deletion are already left out of a bulk edit, so the active row's own state doesn't matter.
  if (rows) return !unique.value && !overLimit.value && rows.rows.length > 0;
  return props.row.editable && !!props.row.setValue;
});
const readOnly = computed(() => !editable.value || large.value !== null);
/** The owner's foreign-key picker for this column (database 1.x §3.1); null when it is in no key. In bulk mode a key
 *  with a unique column can't be filled on every row, so it has no picker: a pick would fill the key only in part. */
const lookup = computed(() => {
  if (!editable.value) return null;
  const found = props.row.foreignKeyLookup?.(props.column.key) ?? null;
  const rows = bulk.value;
  return found && rows && found.columns.some((key) => rows.blocked(key) !== null) ? null : found;
});
const alsoIn = computed(() => (lookup.value ? otherKeys(lookup.value, props.column.key) : []));
const error = shallowRef<string | null>(null);
/** NULL was switched off on a kind with no obvious empty value: the editor waits for one. */
const unNulled = shallowRef(false);
watch(value, () => (unNulled.value = false));
const isNull = computed(() => !mixed.value && value.value === null && !unNulled.value);
const nullState = computed<boolean | 'indeterminate'>(() => (mixed.value ? 'indeterminate' : isNull.value));
const placeholder = computed(() => (mixed.value ? t('rowDetail.bulk.mixed') : undefined));

const NUMERIC = new Set(['number', 'bigint', 'decimal']);
const editorKind = computed(() => {
  const kind = props.column.kind;
  const v = value.value;
  if (kind === 'binary' || (typeof v === 'object' && v !== null && (v.$t === 'binary' || v.$t === 'bytes')))
    return 'binary';
  if (kind === 'json') return 'json';
  if (kind === 'boolean') return 'boolean';
  if (kind === 'enum' && props.column.enumValues) return 'enum';
  if (NUMERIC.has(kind)) return 'number';
  if (kind === 'text' || kind === 'other' || kind === 'array') return 'multiline';
  return 'line';
});

function textOf(v: CellValue): string {
  if (v === null) return '';
  if (typeof v !== 'object') return String(v);
  switch (v.$t) {
    case 'binary':
      return v.hex;
    case 'bytes':
      return v.base64;
    case 'large':
      return v.preview;
    case 'array':
      return JSON.stringify(v.v);
    default:
      return v.v;
  }
}
const text = computed(() => textOf(value.value));

const binary = computed(() => {
  const v = value.value;
  if (typeof v !== 'object' || v === null) return { size: 0, hex: '' };
  if (v.$t === 'binary') return { size: v.size, hex: v.hex };
  if (v.$t === 'bytes') {
    const bytes = atob(v.base64);
    const hex = [...bytes.slice(0, 64)].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    return { size: bytes.length, hex };
  }
  if (v.$t === 'large') return { size: v.size, hex: '' };
  return { size: 0, hex: '' };
});
const sizeLabel = computed(() =>
  t('rowDetail.field.bytes', { count: new Intl.NumberFormat().format(binary.value.size) }, binary.value.size),
);
/** Where results.cell and results.saveCell read this row: where the owner says (`stored`), else the result's own row
 *  at the shown position. Rows a grid inserted aren't there yet; in bulk mode the value isn't one row's. */
const storedAt = computed<{ resultId: string; row: number } | null>(() => {
  if (bulk.value || props.row.values.length === 0) return null;
  if (props.row.stored !== undefined) return props.row.stored;
  return props.row.resultId === null ? null : { resultId: props.row.resultId, row: props.row.rowIndex };
});
const inResult = computed(() => storedAt.value !== null);
// UI clarity: why Load full value and Save to file… are disabled, or null when they aren't.
const storedBlocked = computed(() =>
  inResult.value ? null : bulk.value ? t('rowDetail.field.oneRow') : t('rowDetail.field.notStored'),
);
// Why NULL can't be ticked on a NOT NULL column (a read-only field says why elsewhere), or null.
const nullBlocked = computed(() => (props.column.nullable === false ? t('rowDetail.field.notNull') : null));
/** A commit changed the row: no stored row holds its values, so only running the query again shows them in full.
 *  Load and Save aren't offered; a hint says so instead. */
const committed = computed(() => props.row.stored === null && !bulk.value);

/** The rows an edit began on (null: one row), while focus is in the field; undefined when it isn't. */
let openedFor: readonly number[] | null | undefined;
const root = useTemplateRef<HTMLElement>('root');
/** Bumped to put the editors back to the published value. */
const resets = shallowRef(0);

function onFocusIn(): void {
  openedFor ??= bulk.value ? bulk.value.rows : null;
}
function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget;
  if (!(next instanceof Node) || !root.value?.contains(next)) openedFor = undefined;
}

const sameRows = (a: readonly number[] | null, b: readonly number[] | null): boolean =>
  a === b || (a !== null && b !== null && a.length === b.length && a.every((row, i) => row === b[i]));

/** Stages `values` on the bulk's rows, or through `single` for one row; an edit begun on other rows is dropped. */
function stage(values: Record<string, EditValue>, single: () => void): void {
  error.value = null;
  if (!editable.value) return;
  const rows = bulk.value;
  if (openedFor !== undefined && !sameRows(openedFor, rows?.rows ?? null)) {
    // No silent retargeting (database 1.x §4.5): the field goes back to what the panel shows now.
    openedFor = undefined;
    unNulled.value = false;
    resets.value++;
    return;
  }
  if (rows) rows.setValues(values);
  else single();
}

function commit(next: EditValue): void {
  stage({ [props.column.key]: next }, () => props.row.setValue?.(props.column.key, next));
}

/** A foreign-key pick: every column of the key, one undo step. */
function pick(values: Record<string, EditValue>): void {
  stage(values, () => {
    if (props.row.setValues) props.row.setValues(values);
    else if (Object.keys(values).length === 1)
      props.row.setValue?.(props.column.key, values[props.column.key] ?? null);
  });
}

function commitText(raw: string): void {
  const parsed = parseCellText(raw, {
    kind: props.column.kind,
    nullable: props.column.nullable ?? null,
    typeName: props.column.typeName,
    enumValues: props.column.enumValues ?? null,
  });
  if ('error' in parsed) {
    error.value = t(`rowDetail.field.invalid.${parsed.error}`);
    return;
  }
  commit(parsed.value);
}

function toggleNull(on: boolean): void {
  if (on) return commit(null);
  // Off: text and booleans have an obvious empty value; other kinds, and mixed values, wait for the user to type one.
  if (!mixed.value && props.column.kind === 'text') commit('');
  else if (!mixed.value && props.column.kind === 'boolean') commit(false);
  else unNulled.value = true;
}

async function loadFull(): Promise<void> {
  const at = storedAt.value;
  if (!at) return;
  try {
    const { value: full } = await shell.core.results.cell({
      resultId: at.resultId,
      row: at.row,
      column: props.index,
    });
    loaded.value = full;
  } catch {
    shell.toasts.show({ kind: 'error', title: t('rowDetail.field.loadFailed') });
  }
}

async function save(): Promise<void> {
  const at = storedAt.value;
  if (!at) return;
  let path = await shell.platform.saveFile({
    title: t('rowDetail.field.saveTitle', { column: props.column.name }),
    defaultPath: `${props.column.name}.bin`,
    // The core writes only the path picked here (ROB-99).
    grant: true,
  });
  // A browser can't hand out paths: ask for one (the mock core keeps the file in memory).
  if (path === null && !shell.platform.isElectron)
    path = await shell.dialogs.prompt({
      title: t('rowDetail.field.saveTitle', { column: props.column.name }),
      label: t('rowDetail.field.savePath'),
      confirmLabel: t('rowDetail.field.saveConfirm'),
      initial: `${props.column.name}.bin`,
    });
  if (!path) return;
  try {
    await shell.core.results.saveCell({
      resultId: at.resultId,
      row: at.row,
      column: props.index,
      filePath: path,
    });
    shell.toasts.show({ kind: 'success', title: t('rowDetail.field.saved', { path }) });
  } catch (cause) {
    const message = isSuiteError(cause) || cause instanceof Error ? cause.message : null;
    shell.toasts.show({
      kind: 'error',
      title: t('rowDetail.field.saveFailed'),
      ...(message ? { reason: message } : {}),
    });
  }
}
</script>

<template>
  <div
    ref="root"
    class="flex flex-col gap-1 px-4 py-2"
    :data-testid="testId"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
  >
    <!-- The name comes first and keeps its width (a label is a flex box, so it cut "full_name" to "full_nai" with no
         ellipsis); the type takes what is left and gives way first. -->
    <div class="flex items-center gap-2">
      <CommonLabel
        class="text-text-3 block max-w-[65%] shrink-0 truncate text-xs font-normal"
        :for="`${testId}-value`"
        translate="no"
        :title="column.name"
        >{{ column.name }}</CommonLabel
      >
      <span
        class="text-text-3 min-w-0 flex-1 truncate font-mono text-xs"
        translate="no"
        :title="column.typeName"
        :data-testid="`${testId}.type`"
        >{{ column.typeName }}</span
      >
      <FkPickButton
        v-if="lookup"
        :row="row"
        :lookup="lookup"
        :column-key="column.key"
        :value="value"
        @text="commitText"
        @pick="pick"
      />
      <CommonButton
        v-if="editable && !large"
        size="xs"
        variant="ghost"
        class="text-text-2"
        :title="t('rowDetail.field.setDefault')"
        :aria-label="t('rowDetail.field.setDefault')"
        :data-testid="`${testId}.default`"
        @click="commit({ $default: true })"
      >
        {{ t('rowDetail.field.default') }}
      </CommonButton>
      <label
        class="text-text-3 flex items-center gap-1 text-xs"
        :title="nullBlocked ?? undefined"
        :data-testid="`${testId}.null.reason`"
      >
        <CommonCheckbox
          :model-value="nullState"
          :disabled="!editable || column.nullable === false"
          :data-testid="`${testId}.null`"
          @update:model-value="(on) => toggleNull(on === true)"
        />
        {{ t('rowDetail.field.null') }}
      </label>
    </div>
    <p v-if="unique" class="text-text-2 text-xs" :data-testid="`${testId}.unique`">
      {{ t('rowDetail.bulk.unique') }}
    </p>
    <p
      v-if="mixed && (editorKind === 'boolean' || editorKind === 'binary')"
      class="text-text-2 text-xs"
      :data-testid="`${testId}.mixed`"
    >
      {{ t('rowDetail.bulk.mixed') }}
    </p>
    <p v-if="large" class="text-text-2 flex items-center gap-2 text-xs" :data-testid="`${testId}.large`">
      {{ t('rowDetail.field.large', { size: new Intl.NumberFormat().format(large.size) }) }}
      <span v-if="committed" :data-testid="`${testId}.hint`">{{ t('rowDetail.field.rerun') }}</span>
      <template v-else>
        <CommonButton
          size="xs"
          variant="link"
          :disabled-reason="storedBlocked"
          :data-testid="`${testId}.load`"
          @click="loadFull"
        >
          {{ t('rowDetail.field.load') }}
        </CommonButton>
        <span v-if="storedBlocked" :data-testid="`${testId}.load.reason`">{{ storedBlocked }}</span>
      </template>
    </p>
    <BinaryViewer
      v-if="editorKind === 'binary' && !isNull && !mixed"
      :size="binary.size"
      :hex="binary.hex"
      :save-blocked="storedBlocked"
      :hint="committed ? t('rowDetail.field.rerun') : undefined"
      :test-id="testId"
      :size-label="sizeLabel"
      :save-label="t('rowDetail.field.save')"
      @save="save"
    />
    <JsonEditor
      v-else-if="editorKind === 'json' && !isNull"
      :key="`json-${resets}`"
      :text="text"
      :placeholder="placeholder"
      :read-only="readOnly"
      :label="column.name"
      :test-id="`${testId}.value`"
      @commit="(raw) => commit({ $t: 'json', v: raw })"
      @error="(message) => (error = message === null ? null : t('rowDetail.field.invalidJson', { message }))"
    />
    <ChoiceEditor
      v-else-if="(editorKind === 'boolean' || editorKind === 'enum') && !isNull"
      :key="`choice-${resets}`"
      :kind="editorKind === 'boolean' ? 'boolean' : 'enum'"
      :value="typeof value === 'boolean' || typeof value === 'string' ? value : null"
      :options="column.enumValues ?? []"
      :read-only="readOnly"
      :label="column.name"
      :pick-label="mixed ? t('rowDetail.bulk.mixed') : t('rowDetail.field.pick')"
      :test-id="`${testId}.value`"
      @commit="commit"
    />
    <TextEditor
      v-else-if="!isNull && editorKind !== 'binary'"
      :key="`text-${resets}`"
      :text="text"
      :placeholder="placeholder"
      :multiline="editorKind === 'multiline'"
      :numeric="editorKind === 'number'"
      :read-only="readOnly"
      :label="column.name"
      :test-id="`${testId}.value`"
      @commit="commitText"
    />
    <p
      v-if="alsoIn.length > 0"
      class="text-text-2 text-xs"
      :data-testid="`rowDetail.pick.${column.key}.others`"
    >
      {{ t('rowDetail.pick.alsoIn', { keys: alsoIn.join(', ') }) }}
    </p>
    <p v-if="error" class="text-danger text-xs" role="alert" :data-testid="`${testId}.error`">
      {{ error }}
    </p>
  </div>
</template>

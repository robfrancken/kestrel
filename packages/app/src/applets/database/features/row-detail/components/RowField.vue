<script setup lang="ts">
import { isSuiteError, type CellValue, type EditValue } from '@suite/contracts';
import type { GridColumn } from '@suite/grid';
import { CommonButton, CommonCheckbox, CommonLabel } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { parseCellText } from '../../../../../shared/edits';
import { otherKeys } from '../../../../../shared/foreign-keys';
import { useShell } from '../../../../../shell/use-shell';
import type { ActiveRow } from '../../../../../shell/types';
import BinaryViewer from './editors/BinaryViewer.vue';
import ChoiceEditor from './editors/ChoiceEditor.vue';
import FkPickButton from './FkPickButton.vue';
import JsonEditor from './editors/JsonEditor.vue';
import TextEditor from './editors/TextEditor.vue';

// One column of the active row (WP 2.2 item 9): name, type, a NULL toggle and an editor for the kind. Large values
// load in full through results.cell; binary saves to a file through results.saveCell. Edits go to setValue; a
// foreign-key field also gets Pick… when the row's owner offers a lookup (database 1.x §3.1).
const props = defineProps<{ row: ActiveRow; column: GridColumn; index: number }>();
const shell = useShell();
const { t } = useI18n();

const testId = computed(() => `rowDetail.field.${props.column.key}`);
/** The full value, after "Load full value". */
const loaded = shallowRef<CellValue | null>(null);
watch(
  () => [props.row.resultId, props.row.rowIndex, props.column.key] as const,
  () => (loaded.value = null),
);
const value = computed<CellValue>(() => loaded.value ?? props.row.values[props.index] ?? null);
const large = computed(() => {
  const v = value.value;
  return typeof v === 'object' && v !== null && v.$t === 'large' ? v : null;
});
const editable = computed(
  () => props.row.editable && props.column.editable !== false && !!props.row.setValue,
);
const readOnly = computed(() => !editable.value || large.value !== null);
/** The owner's foreign-key picker for this column (database 1.x §3.1); null when it is in no key. */
const lookup = computed(() =>
  editable.value ? (props.row.foreignKeyLookup?.(props.column.key) ?? null) : null,
);
const alsoIn = computed(() => (lookup.value ? otherKeys(lookup.value, props.column.key) : []));
const error = shallowRef<string | null>(null);
/** NULL was switched off on a kind with no obvious empty value: the editor waits for one. */
const unNulled = shallowRef(false);
watch(value, () => (unNulled.value = false));
const isNull = computed(() => value.value === null && !unNulled.value);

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
/** results.cell and results.saveCell address the result's rows; rows a grid inserted aren't there yet. */
const inResult = computed(() => props.row.resultId !== null && props.row.values.length > 0);

function commit(next: EditValue): void {
  error.value = null;
  if (!editable.value) return;
  props.row.setValue?.(props.column.key, next);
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
  // Off: text and booleans have an obvious empty value; other kinds wait for the user to type one.
  if (props.column.kind === 'text') commit('');
  else if (props.column.kind === 'boolean') commit(false);
  else unNulled.value = true;
}

async function loadFull(): Promise<void> {
  const resultId = props.row.resultId;
  if (!resultId) return;
  try {
    const { value: full } = await shell.core.results.cell({
      resultId,
      row: props.row.rowIndex,
      column: props.index,
    });
    loaded.value = full;
  } catch {
    shell.toasts.show({ kind: 'error', title: t('rowDetail.field.loadFailed') });
  }
}

async function save(): Promise<void> {
  const resultId = props.row.resultId;
  if (!resultId) return;
  let path = await shell.platform.saveFile({
    title: t('rowDetail.field.saveTitle', { column: props.column.name }),
    defaultPath: `${props.column.name}.bin`,
  });
  // A browser can't hand out paths: ask for one (the mock core keeps the file in memory).
  if (path === null && !shell.platform.isElectron)
    path = await shell.dialogs.prompt({
      title: t('rowDetail.field.saveTitle', { column: props.column.name }),
      label: t('rowDetail.field.savePath'),
      initial: `${props.column.name}.bin`,
    });
  if (!path) return;
  try {
    await shell.core.results.saveCell({
      resultId,
      row: props.row.rowIndex,
      column: props.index,
      filePath: path,
    });
    shell.toasts.show({ kind: 'success', title: t('rowDetail.field.saved', { path }) });
  } catch (cause) {
    const message = isSuiteError(cause) || cause instanceof Error ? cause.message : null;
    shell.toasts.show({
      kind: 'error',
      title: t('rowDetail.field.saveFailed'),
      ...(message ? { description: message } : {}),
    });
  }
}
</script>

<template>
  <div class="flex flex-col gap-1 border-b px-3 py-2" :data-testid="testId">
    <div class="flex items-center gap-2">
      <CommonLabel class="min-w-0 flex-1 truncate font-medium" :for="`${testId}-value`">{{
        column.name
      }}</CommonLabel>
      <span class="text-muted-foreground font-mono text-xs" :data-testid="`${testId}.type`">{{
        column.typeName
      }}</span>
      <FkPickButton
        v-if="lookup"
        :row="row"
        :lookup="lookup"
        :column-key="column.key"
        :value="value"
        @text="commitText"
      />
      <label class="text-muted-foreground flex items-center gap-1 text-xs">
        <CommonCheckbox
          :model-value="isNull"
          :disabled="!editable || column.nullable === false"
          :data-testid="`${testId}.null`"
          @update:model-value="(on) => toggleNull(on === true)"
        />
        {{ t('rowDetail.field.null') }}
      </label>
    </div>
    <p
      v-if="large"
      class="text-muted-foreground flex items-center gap-2 text-xs"
      :data-testid="`${testId}.large`"
    >
      {{ t('rowDetail.field.large', { size: new Intl.NumberFormat().format(large.size) }) }}
      <CommonButton
        size="xs"
        variant="link"
        :disabled="!inResult"
        :data-testid="`${testId}.load`"
        @click="loadFull"
      >
        {{ t('rowDetail.field.load') }}
      </CommonButton>
    </p>
    <BinaryViewer
      v-if="editorKind === 'binary' && !isNull"
      :size="binary.size"
      :hex="binary.hex"
      :can-save="inResult"
      :test-id="testId"
      :size-label="sizeLabel"
      :save-label="t('rowDetail.field.save')"
      @save="save"
    />
    <JsonEditor
      v-else-if="editorKind === 'json' && !isNull"
      :text="text"
      :read-only="readOnly"
      :label="column.name"
      :test-id="`${testId}.value`"
      @commit="(raw) => commit({ $t: 'json', v: raw })"
      @error="(message) => (error = message === null ? null : t('rowDetail.field.invalidJson', { message }))"
    />
    <ChoiceEditor
      v-else-if="(editorKind === 'boolean' || editorKind === 'enum') && !isNull"
      :kind="editorKind === 'boolean' ? 'boolean' : 'enum'"
      :value="typeof value === 'boolean' || typeof value === 'string' ? value : null"
      :options="column.enumValues ?? []"
      :read-only="readOnly"
      :label="column.name"
      :pick-label="t('rowDetail.field.pick')"
      :test-id="`${testId}.value`"
      @commit="commit"
    />
    <TextEditor
      v-else-if="!isNull"
      :text="text"
      :multiline="editorKind === 'multiline'"
      :numeric="editorKind === 'number'"
      :read-only="readOnly"
      :label="column.name"
      :test-id="`${testId}.value`"
      @commit="commitText"
    />
    <p
      v-if="alsoIn.length > 0"
      class="text-muted-foreground text-xs"
      :data-testid="`rowDetail.pick.${column.key}.others`"
    >
      {{ t('rowDetail.pick.alsoIn', { keys: alsoIn.join(', ') }) }}
    </p>
    <p v-if="error" class="text-destructive text-xs" role="alert" :data-testid="`${testId}.error`">
      {{ error }}
    </p>
  </div>
</template>

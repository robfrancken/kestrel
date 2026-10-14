<script setup lang="ts">
import { toSuiteError } from '@suite/contracts';
import type { EditMove } from '@suite/grid';
import {
  CommonCombobox,
  CommonComboboxAnchor,
  CommonComboboxInput,
  CommonComboboxItem,
  CommonComboboxList,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useId, useTemplateRef } from 'vue';

import type { ForeignKeyLookup, ForeignKeyOption } from '../../shell/types';
import { cellText, cutText } from './cell-text';
import { fill, type ForeignKeyPickerLabels } from './labels';
import PickerFooter from './PickerFooter.vue';

// The foreign-key picker (database 1.x §3.1, DATA-12): a WAI-ARIA combobox over the referenced table, shown by the
// grid's editor slot (`variant: 'cell'`) and by row detail's Pick… popover (`variant: 'popover'`). 150 ms after the
// last keystroke it searches through the lookup, aborting the search before; ↑/↓ move, Enter picks the highlighted
// row or hands the typed text back, Tab and Shift+Tab pick and move (in a cell), Escape cancels. Database text
// (labels, errors) renders as text, never HTML. A listbox may hold only options, so its messages are said by live
// regions outside it, and a cell's footer (mouse only there) is the input's description.

const props = withDefaults(
  defineProps<{
    lookup: ForeignKeyLookup;
    initialText: string;
    allowNull: boolean;
    labels: ForeignKeyPickerLabels;
    variant: 'cell' | 'popover';
    /** The owner's validation message for typed text. */
    error?: string | null;
  }>(),
  { error: null },
);
const emit = defineEmits<{
  pick: [option: ForeignKeyOption | null, move: EditMove];
  text: [value: string, move: EditMove];
  cancel: [];
}>();

/** The debounce between the last keystroke and the search. */
const SEARCH_DELAY_MS = 150;
const NULL_ITEM = 'null';

const text = ref(props.initialText);
/** null while a search for the current text is on its way. */
const options = shallowRef<ForeignKeyOption[] | null>(null);
const failure = shallowRef<{ title: string | null; message: string } | null>(null);
/** The highlighted item's value: `option-<index>` or NULL_ITEM. */
const highlighted = shallowRef<string | null>(null);
/** The user moved the highlight: only then does a highlighted NULL count (it is never picked by default). */
const navigated = shallowRef(false);
const shown = shallowRef(props.lookup.displayColumn());
const menuOpen = shallowRef(false);
const listId = `fk-picker-${useId()}`;
const root = useTemplateRef<HTMLElement>('root');

const table = computed(() => props.lookup.target.name);
const footerText = computed(() =>
  shown.value === null
    ? fill(props.labels.footerKeysOnly, { table: table.value })
    : fill(props.labels.footer, { table: table.value, column: shown.value }),
);

/** What the list says besides its rows, for screen readers: a listbox may hold only options, so it is said here. */
const status = computed(() => {
  if (options.value === null) return props.labels.loading;
  if (failure.value) return [failure.value.title, failure.value.message].filter(Boolean).join(' ');
  return options.value.length === 0 ? props.labels.noRows : '';
});
const describedBy = `${listId}-footer`;

const keyText = (option: ForeignKeyOption): string =>
  props.lookup.columns.map((column) => cellText(option.values[column] ?? null).text).join(', ');

let controller: AbortController | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

async function search(): Promise<void> {
  controller?.abort();
  const mine = new AbortController();
  controller = mine;
  try {
    const found = await props.lookup.search(text.value, mine.signal);
    if (controller !== mine) return;
    options.value = found;
  } catch (cause) {
    if (controller !== mine || mine.signal.aborted) return;
    options.value = [];
    const error = toSuiteError(cause);
    failure.value =
      error.code === 'TIMEOUT'
        ? { title: null, message: fill(props.labels.slow, { table: table.value }) }
        : { title: fill(props.labels.failed, { table: table.value }), message: error.message };
  }
}

/** The current results are stale: clear them, so nothing stale can be picked, and search after the pause. */
function restart(delay: number): void {
  options.value = null;
  failure.value = null;
  highlighted.value = null;
  navigated.value = false;
  controller?.abort();
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void search();
  }, delay);
}

function onInput(value: string): void {
  if (value === text.value) return;
  text.value = value;
  restart(SEARCH_DELAY_MS);
}

function chooseDisplay(column: string | null): void {
  props.lookup.setDisplayColumn(column);
  shown.value = props.lookup.displayColumn();
  restart(0);
}

function highlightedChoice(): { option: ForeignKeyOption | null } | null {
  const value = highlighted.value;
  if (value === NULL_ITEM) return navigated.value ? { option: null } : null;
  const option = value?.startsWith('option-') ? options.value?.[Number(value.slice(7))] : undefined;
  return option ? { option } : null;
}

const isComposing = (event: KeyboardEvent): boolean => event.isComposing || event.keyCode === 229;

/** In the capture phase, before the combobox's own keys: Enter, Tab and Escape in the input are the picker's. */
function onKeydown(event: KeyboardEvent): void {
  if (event.target !== inputElement()) return;
  // Keys during IME composition confirm or cancel the composition: neither the picker nor the list sees them.
  if (isComposing(event)) {
    event.stopPropagation();
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
    navigated.value = true;
    return;
  }
  const choice = highlightedChoice();
  switch (event.key) {
    case 'Enter':
      if (event.shiftKey) return;
      if (choice) emit('pick', choice.option, 'none');
      else emit('text', text.value, 'none');
      break;
    case 'Tab': {
      if (props.variant !== 'cell') return;
      const move = event.shiftKey ? 'previous' : 'next';
      if (choice) emit('pick', choice.option, move);
      else emit('text', text.value, move);
      break;
    }
    case 'Escape':
      emit('cancel');
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
}

/** In a cell, focus leaving the input (not into its list or menu) ends the edit like the plain editor's blur. */
function onBlur(event: FocusEvent): void {
  if (props.variant !== 'cell' || menuOpen.value || !document.hasFocus()) return;
  const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
  const inside = (element: Element | null | undefined) => (next ? (element?.contains(next) ?? false) : false);
  if (inside(root.value) || inside(document.getElementById(listId))) return;
  if (next instanceof Element && next.closest('[data-fk-picker-menu]')) return;
  emit('text', text.value, 'blur');
}

const inputElement = (): HTMLInputElement | null =>
  root.value?.querySelector<HTMLInputElement>('input') ?? null;

function focusInput(): void {
  const input = inputElement();
  input?.focus();
  input?.setSelectionRange(input.value.length, input.value.length);
}

function onMenuClosed(event: Event): void {
  // In a cell, typing goes on in the input; in a popover the trigger keeps focus, as menus do.
  if (props.variant !== 'cell') return;
  event.preventDefault();
  focusInput();
}

onMounted(() => {
  focusInput();
  void search();
});
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer);
  controller?.abort();
});
</script>

<template>
  <div
    ref="root"
    class="fk-picker"
    :class="variant === 'cell' ? 'fk-picker-cell' : 'flex flex-col gap-1'"
    data-testid="foreignKeys.picker"
    @keydown.capture="onKeydown"
  >
    <CommonCombobox
      :open="true"
      ignore-filter
      :reset-search-term-on-blur="false"
      :reset-search-term-on-select="false"
      class="h-full"
      @highlight="(payload) => (highlighted = payload ? String(payload.value) : null)"
    >
      <CommonComboboxAnchor class="h-full w-full">
        <CommonComboboxInput
          :model-value="text"
          :aria-label="fill(labels.search, { table })"
          :placeholder="fill(labels.search, { table })"
          :aria-invalid="error ? 'true' : undefined"
          :aria-describedby="variant === 'cell' ? describedBy : undefined"
          autocomplete="off"
          spellcheck="false"
          class="h-full py-0 text-xs"
          data-testid="foreignKeys.picker.input"
          @update:model-value="onInput"
          @blur="onBlur"
        />
      </CommonComboboxAnchor>
      <CommonComboboxList
        :id="listId"
        align="start"
        :aria-label="fill(labels.name, { table })"
        class="w-auto min-w-(--reka-popper-anchor-width) max-w-[min(32rem,90vw)] p-1"
        data-testid="foreignKeys.picker.list"
        @mousedown.prevent
      >
        <p
          v-if="error"
          class="text-destructive px-2 py-1 text-xs"
          aria-hidden="true"
          data-testid="foreignKeys.picker.invalid"
        >
          {{ error }}
        </p>
        <div class="max-h-72 overflow-y-auto">
          <p
            v-if="options === null"
            class="text-muted-foreground px-2 py-1.5 text-xs"
            aria-hidden="true"
            data-testid="foreignKeys.picker.loading"
          >
            {{ labels.loading }}
          </p>
          <template v-else>
            <div
              v-if="failure"
              class="text-destructive px-2 py-1.5 text-xs"
              aria-hidden="true"
              data-testid="foreignKeys.picker.error"
            >
              <p v-if="failure.title" class="font-medium">{{ failure.title }}</p>
              <p class="break-words">{{ failure.message }}</p>
            </div>
            <p
              v-else-if="options.length === 0"
              class="text-muted-foreground px-2 py-1.5 text-xs"
              aria-hidden="true"
              data-testid="foreignKeys.picker.empty"
            >
              {{ labels.noRows }}
            </p>
            <CommonComboboxItem
              v-for="(option, index) in options"
              :key="`${index}:${keyText(option)}`"
              :value="`option-${index}`"
              :title="option.label ?? undefined"
              class="py-1 text-xs"
              :data-testid="`foreignKeys.picker.option.${index}`"
              @select.prevent="emit('pick', option, 'none')"
            >
              <span class="shrink-0 font-mono tabular-nums">{{ keyText(option) }}</span>
              <span v-if="option.label !== null" class="text-muted-foreground min-w-0 truncate">{{
                cutText(option.label)
              }}</span>
            </CommonComboboxItem>
            <CommonComboboxItem
              v-if="allowNull"
              :value="NULL_ITEM"
              class="text-muted-foreground py-1 font-mono text-xs"
              data-testid="foreignKeys.picker.null"
              @select.prevent="emit('pick', null, 'none')"
            >
              {{ labels.nullItem }}
            </CommonComboboxItem>
          </template>
        </div>
        <PickerFooter
          v-if="variant === 'cell'"
          v-model:open="menuOpen"
          aria-hidden="true"
          :text="footerText"
          :shown="shown"
          :choices="lookup.displayColumns"
          :shown-by-label="labels.shownBy"
          :keys-only-label="labels.keysOnly"
          :focusable="false"
          @choose="chooseDisplay"
          @closed="onMenuClosed"
        />
      </CommonComboboxList>
    </CommonCombobox>
    <p class="sr-only" role="status" data-testid="foreignKeys.picker.status">{{ status }}</p>
    <p class="sr-only" role="alert">{{ error ?? '' }}</p>
    <p v-if="variant === 'cell'" :id="describedBy" class="sr-only">{{ footerText }}</p>
    <PickerFooter
      v-if="variant === 'popover'"
      v-model:open="menuOpen"
      :text="footerText"
      :shown="shown"
      :choices="lookup.displayColumns"
      :shown-by-label="labels.shownBy"
      :keys-only-label="labels.keysOnly"
      focusable
      @choose="chooseDisplay"
      @closed="onMenuClosed"
    />
  </div>
</template>

<style scoped>
/* In a grid cell the input fills the editor box: no search icon row of its own. */
.fk-picker-cell {
  width: 100%;
  height: 100%;
}

.fk-picker-cell :deep([data-slot='command-input-wrapper']) {
  height: 100%;
  padding: 0 0.5rem;
  border-bottom: 0;
}

.fk-picker-cell :deep([data-slot='command-input-wrapper'] > svg) {
  display: none;
}
</style>

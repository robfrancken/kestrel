<script setup lang="ts">
import type { DbPrincipal } from '@suite/contracts';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { useSidebarRowHeight } from '#app/shared/row-height';
import { principalKey } from '../composables/changes';
import { accountLabel } from '../composables/format';

// The account list (WP 5.11 plan §2.9): a virtualised WAI-ARIA listbox. Focus stays on the list and
// aria-activedescendant names the current account: ↑ ↓, Page Up/Down, Home and End move it (the detail follows),
// typing jumps to the next name that starts with what was typed, Enter moves focus to the detail, and Delete or
// Mod+Backspace asks to drop it. Names come from the server and show through visibleControls. The selected account
// carries the selection bar and ring, not a fill: its pills keep their contrast in every theme.

const props = defineProps<{
  principals: DbPrincipal[];
  selectedKey: string | null;
  /** Keys of the accounts with staged changes. */
  changed: ReadonlySet<string>;
  mac: boolean;
}>();
const emit = defineEmits<{ select: [principal: DbPrincipal]; details: []; drop: [principal: DbPrincipal] }>();
const { t } = useI18n();
const prefix = useId();
const rowHeight = useSidebarRowHeight();

const keyOf = (principal: DbPrincipal): string => principalKey(principal);
const index = computed(() =>
  props.principals.findIndex((principal) => keyOf(principal) === props.selectedKey),
);
const current = computed(() => props.principals[index.value] ?? null);
const optionId = (i: number): string => `${prefix}-option-${i}`;

const scroller = useTemplateRef<HTMLElement>('scroller');
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: props.principals.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => rowHeight.value * 1.6,
    overscan: 12,
    initialRect: { width: 300, height: 400 },
  })),
);
watch(rowHeight, () => virtualizer.value.measure());
watch(index, (i) => {
  if (i >= 0) virtualizer.value.scrollToIndex(i, { align: 'auto' });
});

function move(to: number): void {
  const next = props.principals[Math.max(0, Math.min(props.principals.length - 1, to))];
  if (next) emit('select', next);
}

let typed = '';
let typedAt = 0;
/** Jumps to the next account whose name starts with what was typed in the last half second. */
function typeAhead(char: string): void {
  const now = Date.now();
  typed = now - typedAt > 500 ? char : typed + char;
  typedAt = now;
  const text = typed.toLowerCase();
  const start = typed.length === 1 ? index.value + 1 : Math.max(index.value, 0);
  const ordered = [...props.principals.slice(start), ...props.principals.slice(0, start)];
  const found = ordered.find((principal) => principal.name.toLowerCase().startsWith(text));
  if (found) emit('select', found);
}

function onKeydown(event: KeyboardEvent): void {
  const page = Math.max(1, Math.floor((scroller.value?.clientHeight ?? 400) / (rowHeight.value * 1.6)));
  const mod = props.mac ? event.metaKey : event.ctrlKey;
  const at = index.value;
  const moves: Record<string, number> = {
    ArrowDown: at < 0 ? 0 : at + 1,
    ArrowUp: at < 0 ? 0 : at - 1,
    PageDown: at + page,
    PageUp: at - page,
    Home: 0,
    End: props.principals.length - 1,
  };
  const to = moves[event.key];
  if (to !== undefined) move(to);
  else if (event.key === 'Enter') emit('details');
  else if ((event.key === 'Delete' || (event.key === 'Backspace' && mod)) && current.value)
    emit('drop', current.value);
  else if (event.key.length === 1 && event.key !== ' ' && !event.metaKey && !event.ctrlKey && !event.altKey)
    typeAhead(event.key);
  else return;
  event.preventDefault();
}

const pills = (principal: DbPrincipal) =>
  [
    principal.current ? { tone: 'success', key: 'users.list.you' } : null,
    principal.kind === 'role' ? { tone: 'neutral', key: 'users.list.role' } : null,
    principal.canLogin ? { tone: 'neutral', key: 'users.list.canLogin' } : null,
    principal.locked === true ? { tone: 'warning', key: 'users.list.locked' } : null,
    principal.attributes['superuser'] === true ? { tone: 'warning', key: 'users.list.superuser' } : null,
  ].filter((pill): pill is { tone: 'success' | 'neutral' | 'warning'; key: string } => pill !== null);
</script>

<template>
  <div
    ref="scroller"
    role="listbox"
    tabindex="0"
    class="focus-visible:ring-ring min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2"
    :aria-label="t('users.list.label')"
    :aria-activedescendant="index >= 0 ? optionId(index) : undefined"
    data-testid="users.list.list"
    @keydown="onKeydown"
  >
    <div class="relative w-full" :style="{ height: `${virtualizer.getTotalSize()}px` }">
      <div
        v-for="item in virtualizer.getVirtualItems()"
        :id="optionId(item.index)"
        :key="String(item.key)"
        role="option"
        :aria-selected="item.index === index"
        class="border-line absolute inset-x-0 flex cursor-default flex-col justify-center gap-0.5 border-b px-3"
        :class="
          item.index === index
            ? 'shadow-[inset_3px_0_0_var(--selection-bar),inset_0_0_0_1px_var(--accent-ring)]'
            : 'hover:bg-surface-2'
        "
        :style="{ height: `${item.size}px`, transform: `translateY(${item.start}px)` }"
        :data-principal="keyOf(principals[item.index]!)"
        data-testid="users.list.row"
        @click="emit('select', principals[item.index]!)"
      >
        <span class="flex min-w-0 items-center gap-1.5 text-sm" dir="ltr" style="unicode-bidi: isolate">
          <span class="truncate" translate="no">{{ accountLabel(principals[item.index]!) }}</span>
          <span
            v-if="changed.has(keyOf(principals[item.index]!))"
            class="text-warning flex shrink-0 items-center gap-1 text-xs"
            data-testid="users.list.changed"
            ><span class="bg-warning size-1.5 rounded-full" aria-hidden="true" />{{
              t('users.list.changed')
            }}</span
          >
        </span>
        <span class="flex flex-wrap gap-1">
          <StatusPill
            v-for="pill in pills(principals[item.index]!)"
            :key="pill.key"
            :tone="pill.tone"
            :label="t(pill.key)"
          />
        </span>
      </div>
    </div>
  </div>
</template>

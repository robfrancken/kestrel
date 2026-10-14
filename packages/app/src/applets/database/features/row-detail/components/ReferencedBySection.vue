<script setup lang="ts">
import { isSuiteError } from '@suite/contracts';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, triggerRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { ActiveRow, RowReference } from '../../../../../shell/types';

// Referenced by (database 1.x §3.1, DATA-13): the foreign keys that point at the active row, each with Open and
// Count. Counts run only when asked (an exact table.count can scan an unindexed column), can be cancelled, and are
// cancelled when the row changes or the panel closes.
const props = defineProps<{ row: ActiveRow }>();
const { t } = useI18n();

type CountState =
  | { status: 'counting'; controller: AbortController }
  | { status: 'done'; count: number }
  | { status: 'failed'; message: string };

const references = computed<readonly RowReference[]>(() => props.row.referencedBy?.() ?? []);
const counts = shallowRef(new Map<string, CountState>());
const entries = computed(() =>
  references.value.map((reference) => ({ reference, state: counts.value.get(reference.constraint) ?? null })),
);

function set(constraint: string, state: CountState | null): void {
  if (state) counts.value.set(constraint, state);
  else counts.value.delete(constraint);
  triggerRef(counts);
}

function cancelAll(): void {
  for (const state of counts.value.values()) if (state.status === 'counting') state.controller.abort();
  counts.value = new Map();
}

async function count(reference: RowReference): Promise<void> {
  const controller = new AbortController();
  set(reference.constraint, { status: 'counting', controller });
  try {
    const found = await reference.count(controller.signal);
    if (!controller.signal.aborted) set(reference.constraint, { status: 'done', count: found });
  } catch (cause) {
    if (controller.signal.aborted) return;
    const message = isSuiteError(cause) || cause instanceof Error ? cause.message : String(cause);
    set(reference.constraint, { status: 'failed', message });
  }
}

function cancel(reference: RowReference): void {
  const state = counts.value.get(reference.constraint);
  if (state?.status === 'counting') state.controller.abort();
  set(reference.constraint, null);
}

watch(() => [props.row.tabId, props.row.resultId, props.row.rowIndex] as const, cancelAll);
onBeforeUnmount(cancelAll);

const testId = (reference: RowReference) => `rowDetail.referencedBy.${reference.constraint}`;
const rows = (n: number) => t('rowDetail.referencedBy.rows', { count: new Intl.NumberFormat().format(n) }, n);
</script>

<template>
  <section
    v-if="references.length > 0"
    class="flex flex-col gap-1 px-3 py-2"
    data-testid="rowDetail.referencedBy"
  >
    <h3 class="text-muted-foreground text-xs font-medium">{{ t('rowDetail.referencedBy.title') }}</h3>
    <ul class="flex flex-col gap-1">
      <li
        v-for="{ reference, state } in entries"
        :key="reference.constraint"
        class="flex min-w-0 items-center gap-2 text-xs"
        :data-testid="testId(reference)"
      >
        <span class="min-w-0 flex-1 truncate" :title="reference.constraint">{{
          t('rowDetail.referencedBy.item', {
            table: reference.table.name,
            columns: reference.columns.join(', '),
          })
        }}</span>
        <span
          v-if="state?.status === 'counting'"
          class="text-muted-foreground flex items-center gap-1"
          role="status"
          :data-testid="`${testId(reference)}.counting`"
        >
          <CommonSpinner class="size-3" />
          {{ t('rowDetail.referencedBy.counting') }}
        </span>
        <span
          v-else-if="state?.status === 'done'"
          class="tabular-nums"
          role="status"
          :data-testid="`${testId(reference)}.result`"
          >{{ rows(state.count) }}</span
        >
        <span
          v-else-if="state?.status === 'failed'"
          class="text-destructive truncate"
          role="alert"
          :title="state.message"
          :data-testid="`${testId(reference)}.error`"
          >{{ state.message }}</span
        >
        <CommonButton
          v-if="state?.status === 'counting'"
          size="xs"
          variant="ghost"
          :data-testid="`${testId(reference)}.cancel`"
          @click="cancel(reference)"
        >
          {{ t('rowDetail.referencedBy.cancel') }}
        </CommonButton>
        <CommonButton
          v-else
          size="xs"
          variant="ghost"
          :data-testid="`${testId(reference)}.count`"
          @click="count(reference)"
        >
          {{ t('rowDetail.referencedBy.count') }}
        </CommonButton>
        <CommonButton
          size="xs"
          variant="ghost"
          :data-testid="`${testId(reference)}.open`"
          @click="reference.open().catch(() => undefined)"
        >
          {{ t('rowDetail.referencedBy.open') }}
        </CommonButton>
      </li>
    </ul>
  </section>
</template>

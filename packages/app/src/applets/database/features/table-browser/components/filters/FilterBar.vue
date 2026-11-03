<script setup lang="ts">
import { toSuiteError, type SuiteError } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { Braces, Code, ListPlus, Plus, SquareTerminal } from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import SqlPreview from '#app/shared/components/SqlPreview.vue';
import { dialectOf } from '#app/shared/dialect';
import { useShell } from '#app/shell/use-shell';
import type { TableTabController } from '#app/applets/database/features/table-browser/stores/table-tabs';
import FilterGroup from './FilterGroup.vue';

// The filter bar (WP 2.2 item 4, DATA-4): the draft filter tree, Apply all (Enter in any value applies too), and
// "Show SQL", which previews the draft with table.sql in a read-only editor.
const props = defineProps<{ controller: TableTabController; engine: string | null }>();
const { t } = useI18n();

const columns = computed(() => props.controller.result.value?.columns ?? []);
const draft = computed(() => props.controller.filterDraft.value);
const showing = shallowRef(false);
/** Why table.sql failed for the last Show SQL, or null. */
const sqlError = shallowRef<SuiteError | null>(null);

const shell = useShell();
// UI clarity: why Clear and "Open in new query tab" are disabled, or null when they aren't.
const clearBlocked = computed(() =>
  draft.value.items.length === 0 && !props.controller.payload.value.filters
    ? t('tableBrowser.filters.clearNone')
    : null,
);
const openBlocked = computed(() =>
  !shell.commands.exists('query.newTab')
    ? t('tableBrowser.filters.openUnavailable')
    : sqlError.value
      ? t('tableBrowser.filters.sqlFailed')
      : props.controller.sqlPreview.value === ''
        ? t('tableBrowser.filters.sqlLoading')
        : null,
);

/** The filter SQL in a new query tab, where the user can edit and run it. */
function openInQuery(): void {
  showing.value = false;
  void shell.commands.execute('query.newTab', {
    sql: props.controller.sqlPreview.value,
    connectionId: props.controller.payload.value.ref.connectionId,
  });
}

async function showSql(): Promise<void> {
  showing.value = true;
  sqlError.value = null;
  try {
    await props.controller.previewSql();
  } catch (cause) {
    sqlError.value = toSuiteError(cause);
  }
}

function clear(): void {
  props.controller.updateDraft((draft) => void (draft.items = []));
  void props.controller.applyDraft();
}
</script>

<template>
  <section
    class="bg-surface-2 flex max-h-64 flex-col gap-2 overflow-auto border-line border-b px-2 py-2"
    :aria-label="t('tableBrowser.filters.label')"
    data-testid="tableBrowser.filters"
  >
    <FilterGroup :group="draft" :controller="controller" :columns="columns" root />
    <div class="flex flex-wrap items-center gap-1">
      <CommonButton
        size="xs"
        variant="outline"
        data-testid="tableBrowser.filters.add"
        @click="controller.addCondition()"
      >
        <Plus class="size-3" />
        {{ t('tableBrowser.filters.add') }}
      </CommonButton>
      <CommonButton
        size="xs"
        variant="ghost"
        data-testid="tableBrowser.filters.addGroup"
        @click="controller.addGroup()"
      >
        <ListPlus class="size-3" />
        {{ t('tableBrowser.filters.addGroup') }}
      </CommonButton>
      <CommonButton
        size="xs"
        variant="ghost"
        data-testid="tableBrowser.filters.addRaw"
        @click="controller.addRaw()"
      >
        <Braces class="size-3" />
        {{ t('tableBrowser.filters.addRaw') }}
      </CommonButton>
      <div class="flex-1" />
      <CommonButton size="xs" variant="ghost" data-testid="tableBrowser.filters.showSql" @click="showSql">
        <Code class="size-3" />
        {{ t('tableBrowser.filters.showSql') }}
      </CommonButton>
      <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
      <span
        class="inline-flex"
        :title="clearBlocked ?? undefined"
        :tabindex="clearBlocked ? 0 : undefined"
        data-testid="tableBrowser.filters.clear.reason"
      >
        <CommonButton
          size="xs"
          variant="ghost"
          :disabled="clearBlocked !== null"
          data-testid="tableBrowser.filters.clear"
          @click="clear"
        >
          {{ t('tableBrowser.filters.clear') }}
        </CommonButton>
      </span>
      <CommonButton size="xs" data-testid="tableBrowser.filters.applyAll" @click="controller.applyDraft()">
        {{ t('tableBrowser.filters.applyAll') }}
      </CommonButton>
    </div>
    <CommonDialog v-model:open="showing">
      <CommonDialogContent class="sm:max-w-2xl">
        <CommonDialogHeader>
          <CommonDialogTitle>{{ t('tableBrowser.filters.sqlTitle') }}</CommonDialogTitle>
          <CommonDialogDescription>{{ t('tableBrowser.filters.sqlDescription') }}</CommonDialogDescription>
        </CommonDialogHeader>
        <ErrorBlock
          v-if="sqlError"
          :error="sqlError"
          :title="t('tableBrowser.filters.sqlFailedTitle')"
          data-testid="tableBrowser.filters.sqlError"
        />
        <SqlPreview
          v-else
          :sql="controller.sqlPreview.value"
          :dialect="dialectOf(engine)"
          test-id="tableBrowser.filters.sqlPreview"
        />
        <CommonDialogFooter>
          <p
            v-if="openBlocked"
            class="text-text-2 self-center text-xs"
            data-testid="tableBrowser.filters.openInQuery.reason"
          >
            {{ openBlocked }}
          </p>
          <CommonButton
            variant="outline"
            :disabled="openBlocked !== null"
            data-testid="tableBrowser.filters.openInQuery"
            @click="openInQuery"
          >
            <SquareTerminal class="size-3.5" />{{ t('tableBrowser.filters.openInQuery') }}
          </CommonButton>
        </CommonDialogFooter>
      </CommonDialogContent>
    </CommonDialog>
  </section>
</template>

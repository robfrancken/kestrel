<script setup lang="ts">
import { SqlEditor, type EditorSettings } from '@suite/sql-editor';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { Braces, Code, ListPlus, Plus } from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { dialectOf } from '../../composables/dialect';
import type { TableTabController } from '../../stores/table-tabs';
import FilterGroup from './FilterGroup.vue';

// The filter bar (WP 2.2 item 4, DATA-4): the draft filter tree, Apply all (Enter in any value applies too), and
// "Show SQL", which previews the draft with table.sql in a read-only editor.
const props = defineProps<{ controller: TableTabController; engine: string | null }>();
const { t } = useI18n();

const columns = computed(() => props.controller.result.value?.columns ?? []);
const draft = computed(() => props.controller.filterDraft.value);
const showing = shallowRef(false);
const SETTINGS: EditorSettings = {
  fontFamily: '',
  fontSize: 13,
  tabSize: 2,
  lineNumbers: false,
  wordWrap: true,
  autocomplete: false,
};

async function showSql(): Promise<void> {
  showing.value = true;
  await props.controller.previewSql();
}

function clear(): void {
  props.controller.updateDraft((draft) => void (draft.items = []));
  void props.controller.applyDraft();
}
</script>

<template>
  <section
    class="bg-muted/30 flex max-h-64 flex-col gap-2 overflow-auto border-b px-2 py-2"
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
      <CommonButton
        size="xs"
        variant="ghost"
        :disabled="draft.items.length === 0 && !controller.payload.value.filters"
        data-testid="tableBrowser.filters.clear"
        @click="clear"
      >
        {{ t('tableBrowser.filters.clear') }}
      </CommonButton>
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
        <div class="rounded-md border" data-testid="tableBrowser.filters.sqlPreview">
          <SqlEditor
            :model-value="controller.sqlPreview.value"
            :dialect="dialectOf(engine)"
            :settings="SETTINGS"
            read-only
          />
        </div>
      </CommonDialogContent>
    </CommonDialog>
  </section>
</template>

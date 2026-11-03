<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { onBeforeUnmount, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { createLatestSearch } from '#app/shared/composables/latest-search';
import { useShell } from '#app/shell/use-shell';
import { shown } from '../composables/labels';
import type { DiagramSession } from '../composables/session';

// A scope too big to draw whole (WP 5.8 plan §2.10): search its tables (schema.search, 100 ms after the last key) and
// pick one to see with its related tables. Nothing reads the whole scope.
const props = defineProps<{ session: DiagramSession }>();
const { t } = useI18n();
const shell = useShell();

const text = shallowRef('');
const found = shallowRef<string[] | null>(null);
const search = createLatestSearch(
  async (query, signal) => {
    const p = props.session.payload.value;
    const { items } = await shell.core.schema.search(
      { connectionId: props.session.connectionId, query, kinds: ['table'], limit: 50 },
      { signal },
    );
    return items
      .map((item) => item.ref)
      .filter((ref) => (p.database === null || ref.database === p.database) && ref.schema === p.schema)
      .map((ref) => ref.name);
  },
  (names) => (found.value = names),
);
onBeforeUnmount(() => search.dispose());

function input(value: string | number): void {
  text.value = String(value);
  search.set(text.value);
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-md flex-col gap-3 p-6" data-testid="erDiagram.picker">
    <h2 class="text-title">
      {{ t('erDiagram.tooMany.title', { n: session.count.value.toLocaleString() }) }}
    </h2>
    <p class="text-text-2">{{ t('erDiagram.tooMany.description') }}</p>
    <CommonInput
      :model-value="text"
      :aria-label="t('erDiagram.picker.search')"
      :placeholder="t('erDiagram.picker.search')"
      data-testid="erDiagram.picker.search"
      @update:model-value="input"
    />
    <p
      v-if="found && found.length === 0"
      class="text-text-2 flex flex-wrap items-center gap-2 text-xs"
      data-testid="erDiagram.picker.none"
    >
      {{ t('erDiagram.picker.none') }}
      <CommonButton
        size="xs"
        variant="outline"
        data-testid="erDiagram.picker.clearSearch"
        @click="input('')"
        >{{ t('erDiagram.clearSearch') }}</CommonButton
      >
    </p>
    <ul v-if="found" class="flex flex-col">
      <li v-for="name in found" :key="name">
        <CommonButton
          variant="ghost"
          size="sm"
          class="w-full justify-start"
          :data-testid="`erDiagram.picker.item.${name}`"
          @click="session.showRelated(name)"
        >
          {{ shown(name) }}
        </CommonButton>
      </li>
    </ul>
  </div>
</template>

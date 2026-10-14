<script setup lang="ts">
import type { TableStructure } from '@suite/contracts';

import { CommonTextarea } from '@suite/ui-kit';

import { useT } from '#app/applets/database/features/structure/composables/context';
import type { StagedEditor } from '#app/applets/database/features/structure/stores/staged';

// Info (WP 2.4 item 1): the engine's facts about the table (TableStructure.info) and its comment, editable on tables.
const props = defineProps<{ structure: TableStructure; editor?: StagedEditor | null }>();

function setComment(value: string | number): void {
  const draft = props.editor?.draft;
  if (draft) draft.comment = String(value);
}
const t = useT();

/** A known fact gets a translated label; anything else shows its key. */
function label(key: string): string {
  const id = `structure.info.key.${key}`;
  const text = t(id);
  return text === id ? key : text;
}
</script>

<template>
  <dl class="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 p-3 text-sm" data-testid="structure.info">
    <template v-for="(value, key) in structure.info" :key="key">
      <dt class="text-muted-foreground">{{ label(String(key)) }}</dt>
      <dd class="font-mono" :data-testid="`structure.info.${key}`">{{ value }}</dd>
    </template>
    <dt class="text-muted-foreground">{{ t('structure.info.comment') }}</dt>
    <dd v-if="editor">
      <CommonTextarea
        :model-value="editor.draft.comment"
        class="min-h-16 text-sm"
        :aria-label="t('structure.info.comment')"
        data-testid="structure.info.commentInput"
        @update:model-value="setComment"
      />
    </dd>
    <dd v-else data-testid="structure.info.comment">
      <template v-if="structure.comment">{{ structure.comment }}</template>
      <span v-else class="text-muted-foreground italic">{{ t('structure.info.noComment') }}</span>
    </dd>
  </dl>
</template>

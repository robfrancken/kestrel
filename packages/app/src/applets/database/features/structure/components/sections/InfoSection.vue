<script setup lang="ts">
import type { TableStructure } from '@suite/contracts';

import { useT } from '../../composables/context';

// Info (WP 2.4 item 1): the engine's facts about the table (TableStructure.info) and its comment.
defineProps<{ structure: TableStructure }>();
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
    <dd data-testid="structure.info.comment">
      <template v-if="structure.comment">{{ structure.comment }}</template>
      <span v-else class="text-muted-foreground italic">{{ t('structure.info.noComment') }}</span>
    </dd>
  </dl>
</template>

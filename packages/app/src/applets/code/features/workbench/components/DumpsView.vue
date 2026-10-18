<script setup lang="ts">
import type { CodeValueNode } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import ValueTree from './ValueTree.vue';

// The run's dump() calls (run-code design §3.2 "Captures"), in order, each as a tree.
defineProps<{ dumps: readonly CodeValueNode[] }>();
const { t } = useI18n();
</script>

<template>
  <p v-if="dumps.length === 0" class="text-text-3 p-3 text-xs" data-testid="code.dumps.empty">
    {{ t('code.dumps.empty') }}
  </p>
  <ol v-else class="grid gap-2 p-2">
    <li
      v-for="(dump, index) in dumps"
      :key="index"
      class="border-line-faint border-b pb-2 last:border-b-0"
      :data-testid="`code.dumps.${index}`"
    >
      <p class="text-text-3 px-1 text-xs">{{ t('code.dumps.item', { n: index + 1 }) }}</p>
      <ValueTree :node="dump" :path="`dump${index}`" />
    </li>
  </ol>
</template>

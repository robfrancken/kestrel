<script setup lang="ts">
import type { CodeValueNode } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import ValueNode from './ValueNode.vue';

// A PHP value as a tree (run-code design §6 "Output"): the root open, everything below it on demand.
defineProps<{ node: CodeValueNode; path?: string }>();
const { t } = useI18n();
</script>

<template>
  <ul class="text-data font-mono" :aria-label="t('code.value.label')" data-testid="code.result.tree">
    <ValueNode :node="node" :label="null" :path="path ?? 'root'" :depth="0" />
  </ul>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import type { RunOutput } from '../stores/runs';

// What the run echoed (run-code design §3.2): stdout as it came, stderr (PHP's warnings) marked.
defineProps<{ output: RunOutput['output'] }>();
const { t } = useI18n();
</script>

<template>
  <p v-if="output.length === 0" class="text-text-3 p-3 text-xs" data-testid="code.output.empty">
    {{ t('code.output.empty') }}
  </p>
  <pre
    v-else
    class="text-data text-text m-0 p-3 font-mono break-words whitespace-pre-wrap"
    data-testid="code.output.text"
  ><span
      v-for="(chunk, index) in output"
      :key="index"
      :data-stream="chunk.stream"
      :class="chunk.stream === 'stderr' ? 'text-danger border-danger -ml-2 border-l-2 pl-1.5' : ''"
      :title="chunk.stream === 'stderr' ? t('code.output.stderr') : undefined"
      :data-testid="`code.output.chunk.${index}`"
    >{{ chunk.text }}</span></pre>
</template>

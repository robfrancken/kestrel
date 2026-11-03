<script setup lang="ts">
import { Check, Copy } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { answerBlocks } from '../composables/answer';

// An answer from the AI, as text only (WP 5.17 plan §3.7.3, AI-5): paragraphs keep their line breaks, fenced code
// shows in <pre> with Copy. Nothing renders as HTML, and there are no links or images, so an answer can't load a URL
// or act on anything; Copy only copies.
const props = defineProps<{ text: string; testid: string }>();
const { t } = useI18n();
const shell = useShell();

const blocks = computed(() => answerBlocks(props.text));
const copied = shallowRef<number | null>(null);

async function copy(index: number, code: string): Promise<void> {
  await shell.platform.clipboard.writeText(code).catch(() => undefined);
  copied.value = index;
  setTimeout(() => {
    if (copied.value === index) copied.value = null;
  }, 1500);
}
</script>

<template>
  <div class="grid gap-2 text-sm" :data-testid="testid">
    <template v-for="(block, index) in blocks" :key="index">
      <p
        v-if="block.kind === 'text'"
        class="break-words whitespace-pre-wrap"
        :data-testid="`${testid}.text.${index}`"
      >
        {{ block.text }}
      </p>
      <div v-else class="border-line bg-surface-1 relative rounded-md border">
        <pre
          class="max-h-80 overflow-auto p-2 pr-10 font-mono text-xs whitespace-pre-wrap"
          :aria-label="block.lang ?? t('aiAssistant.answer.code')"
          :data-testid="`${testid}.code.${index}`"
        ><code>{{ block.text }}</code></pre>
        <CommonButton
          variant="ghost"
          size="icon-sm"
          class="absolute top-1 right-1"
          :aria-label="copied === index ? t('aiAssistant.answer.copied') : t('aiAssistant.answer.copy')"
          :title="copied === index ? t('aiAssistant.answer.copied') : t('aiAssistant.answer.copy')"
          :data-testid="`${testid}.copy.${index}`"
          @click="copy(index, block.text)"
        >
          <Check v-if="copied === index" aria-hidden="true" />
          <Copy v-else aria-hidden="true" />
        </CommonButton>
      </div>
    </template>
  </div>
</template>

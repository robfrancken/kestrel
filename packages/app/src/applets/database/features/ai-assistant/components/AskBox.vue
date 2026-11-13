<script setup lang="ts">
import { Sparkles, Wrench } from '@lucide/vue';
import { AI_ROWS_MAX, toSuiteError } from '@suite/contracts';
import {
  CommonBadge,
  CommonIconTile,
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonSpinner,
  CommonTextarea,
} from '@suite/ui-kit';
import { computed, nextTick, onMounted, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useAssistant, type AskState } from '../composables/assistant';
import AnswerText from './AnswerText.vue';
import BlockedNotice from './BlockedNotice.vue';
import ContextChip from './ContextChip.vue';

// The Ask box (WP 5.17 plan §3.7.3, AI-6): above the cursor, a text area, the context chip, Send and Cancel. While the
// AI writes it shows the answer so far, as text; once done, the SQL goes to the editor as a suggestion and the box
// steps aside. Fix with AI uses the same box without the text area. Escape closes it; nothing in it runs anything.
// UI-27 (board NebAI): a floating card with a sparkle tile, the rows attached as a blue badge, and Cancel and Send.
const props = defineProps<{ state: AskState }>();
const assistant = useAssistant();
const { t } = useI18n();

const prompt = useTemplateRef<{ $el: HTMLTextAreaElement } | HTMLTextAreaElement>('prompt');
const cancelButton = useTemplateRef<{ $el: HTMLButtonElement }>('cancelButton');
const busy = computed(() => props.state.phase === 'preparing' || props.state.phase === 'writing');
const generating = computed(() => props.state.task === 'generate');
const canSend = computed(() => generating.value && !busy.value && props.state.prompt.trim() !== '');
// UI clarity: why Send and the context chip are disabled, or null when they aren't. While the AI works, the status
// line with its spinner says so, so Send gives no reason of its own then.
const sendBlocked = computed(() =>
  generating.value && !busy.value && props.state.prompt.trim() === '' ? t('aiAssistant.ask.typeFirst') : null,
);
const chipBlocked = computed(() =>
  generating.value && props.state.prompt.trim() === '' && props.state.preview === null
    ? t('aiAssistant.chip.typeFirst')
    : null,
);
const failure = computed(() => {
  const value = props.state.failure;
  if (value === null) return null;
  return value === 'noSql'
    ? t('aiAssistant.ask.noSql')
    : toSuiteError(value).message || t('aiAssistant.failed');
});

/** Above the cursor when there is room, else below it; inside the window either way. */
const position = computed(() => {
  const anchor = props.state.anchor;
  const width = Math.min(448, window.innerWidth - 32);
  const left = anchor
    ? Math.min(Math.max(16, anchor.left - 16), window.innerWidth - width - 16)
    : (window.innerWidth - width) / 2;
  const place =
    anchor && anchor.top > 280
      ? { bottom: `${window.innerHeight - anchor.top + 8}px` }
      : { top: `${(anchor?.bottom ?? 96) + 8}px` };
  return { left: `${left}px`, width: `${width}px`, ...place };
});

function focusFirst(): void {
  void nextTick(() => {
    const target = generating.value ? prompt.value : cancelButton.value;
    const el = target && '$el' in target ? target.$el : target;
    (el as HTMLElement | null)?.focus();
  });
}
onMounted(focusFirst);
watch(() => props.state.id, focusFirst);

function onPromptKey(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  if (canSend.value) void assistant?.sendAsk();
}
function onRows(value: string | number): void {
  const count = Math.round(Number(value));
  if (Number.isFinite(count)) assistant?.setRowCount(Math.min(AI_ROWS_MAX, Math.max(1, count)));
}
</script>

<template>
  <div
    class="bg-popover text-popover-foreground fixed z-50 grid w-96 max-w-[calc(100vw-2rem)] gap-3 rounded-[14px] p-3.5 shadow-[0_0_0_1px_var(--border),0_12px_32px_var(--shadow)]"
    :style="position"
    role="dialog"
    aria-modal="false"
    aria-labelledby="ai-ask-title"
    :data-phase="state.phase"
    :data-task="state.task"
    data-testid="aiAssistant.ask"
    @keydown.esc.stop.prevent="assistant?.closeAsk()"
  >
    <div class="flex items-center gap-2">
      <CommonIconTile :size="30" applet="code"
        ><component :is="generating ? Sparkles : Wrench" aria-hidden="true"
      /></CommonIconTile>
      <h2 id="ai-ask-title" class="m-0 text-sm font-semibold">
        {{ generating ? t('aiAssistant.ask.title') : t('aiAssistant.ask.fixTitle') }}
      </h2>
      <CommonBadge v-if="state.rows" tone="info" class="ml-auto" data-testid="aiAssistant.ask.rowsBadge">
        {{ t('aiAssistant.ask.rows', { count: state.rows.count }, state.rows.count) }}
      </CommonBadge>
    </div>
    <template v-if="generating">
      <CommonLabel for="ai-ask-prompt" class="sr-only">{{ t('aiAssistant.ask.label') }}</CommonLabel>
      <CommonTextarea
        id="ai-ask-prompt"
        ref="prompt"
        class="bg-neutral-soft min-h-16 border-0 text-sm"
        :model-value="state.prompt"
        :placeholder="t('aiAssistant.ask.placeholder')"
        :disabled="busy"
        aria-describedby="ai-ask-keys"
        data-testid="aiAssistant.ask.prompt"
        @update:model-value="assistant?.setPrompt(String($event))"
        @keydown="onPromptKey"
      />
      <p id="ai-ask-keys" class="text-text-2 text-xs">{{ t('aiAssistant.ask.keys') }}</p>
    </template>
    <div v-if="state.rows" class="flex items-center gap-2">
      <CommonLabel for="ai-ask-rows" class="text-xs">{{ t('aiAssistant.ask.rowsLabel') }}</CommonLabel>
      <CommonInput
        id="ai-ask-rows"
        type="number"
        class="h-7 w-20 text-xs"
        :min="1"
        :max="AI_ROWS_MAX"
        :model-value="state.rows.count"
        :disabled="busy"
        data-testid="aiAssistant.ask.rows"
        @update:model-value="onRows"
      />
    </div>
    <div
      v-if="busy"
      class="text-text-2 flex items-center gap-2 text-xs"
      role="status"
      data-testid="aiAssistant.ask.status"
    >
      <CommonSpinner class="size-3.5" aria-hidden="true" />
      {{ state.phase === 'writing' ? t('aiAssistant.ask.writing') : t('aiAssistant.ask.preparing') }}
    </div>
    <div v-if="state.text !== '' && state.phase !== 'editing'" class="max-h-48 overflow-auto">
      <AnswerText :text="state.text" testid="aiAssistant.ask.answer" />
    </div>
    <BlockedNotice v-if="state.phase === 'blocked' && state.blocked" :reason="state.blocked" />
    <p
      v-if="state.phase === 'failed' && failure"
      class="text-destructive text-sm"
      role="alert"
      data-testid="aiAssistant.ask.failure"
    >
      {{ failure }}
    </p>
    <div class="flex items-center gap-2">
      <ContextChip :preview="state.preview" :blocked="chipBlocked" testid="aiAssistant.ask.context" />
      <CommonButton
        ref="cancelButton"
        variant="secondary"
        size="sm"
        class="ml-auto"
        data-testid="aiAssistant.ask.cancel"
        @click="assistant?.closeAsk()"
      >
        {{ t('aiAssistant.ask.cancel') }}
      </CommonButton>
      <!-- Off while the AI works (the status line says so) or, with a reason, while the prompt is empty. -->
      <CommonButton
        v-if="generating || state.phase === 'failed'"
        size="sm"
        :disabled="busy"
        :disabled-reason="sendBlocked"
        data-testid="aiAssistant.ask.send"
        @click="assistant?.sendAsk()"
      >
        {{ state.phase === 'failed' ? t('aiAssistant.ask.tryAgain') : t('aiAssistant.ask.send') }}
      </CommonButton>
    </div>
  </div>
</template>

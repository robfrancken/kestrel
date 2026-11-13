<script setup lang="ts">
import { toSuiteError } from '@suite/contracts';
import { CommonButton, CommonIconTile, CommonSpinner } from '@suite/ui-kit';
import { MessageSquareText, Sparkles } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { answerSections } from '../composables/answer';
import { useAssistant } from '../composables/assistant';
import AnswerText from './AnswerText.vue';
import BlockedNotice from './BlockedNotice.vue';
import ContextChip from './ContextChip.vue';

// Explain query and Why is this slow? (WP 5.17 plan §3.7.3, AI-7): the answer streams in, split at the instructions' headings, as text with
// each code block's Copy. Nothing in it inserts or runs anything. UI-27 (board NebAI): a sparkle tile in the header,
// and each section as a row: a tile, its heading and its text.
const assistant = useAssistant();
const { t } = useI18n();

const state = computed(() => assistant?.explain.value ?? null);
const busy = computed(() => state.value?.phase === 'preparing' || state.value?.phase === 'writing');
const sections = computed(() => answerSections(state.value?.text ?? ''));
// UI clarity: why the context chip is disabled, or null when it isn't.
const chipBlocked = computed(() => {
  if (!state.value || state.value.preview !== null) return null;
  return busy.value ? t('aiAssistant.chip.preparing') : t('aiAssistant.chip.nothingSent');
});
const failure = computed(() =>
  state.value?.failure ? toSuiteError(state.value.failure).message || t('aiAssistant.failed') : null,
);
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="aiAssistant.panel">
    <EmptyState
      v-if="!state"
      :title="t('aiAssistant.panel.empty')"
      :action="{ label: t('aiAssistant.command.explainQuery'), commandId: 'ai.explainQuery' }"
      data-testid="aiAssistant.panel.empty"
    />
    <template v-else>
      <div class="border-line-faint flex flex-wrap items-center gap-2.5 border-b px-3 py-3">
        <CommonIconTile :size="30" applet="code"><Sparkles aria-hidden="true" /></CommonIconTile>
        <h2 class="m-0 text-sm font-semibold" data-testid="aiAssistant.panel.heading">
          {{
            t(state.task === 'explainPlan' ? 'aiAssistant.panel.planTitle' : 'aiAssistant.panel.explainTitle')
          }}
        </h2>
        <ContextChip :preview="state.preview" :blocked="chipBlocked" testid="aiAssistant.panel.context" />
        <CommonButton
          v-if="busy"
          variant="outline"
          size="xs"
          class="ml-auto"
          data-testid="aiAssistant.panel.stop"
          @click="assistant?.cancelExplain()"
        >
          {{ t('aiAssistant.panel.stop') }}
        </CommonButton>
        <CommonButton
          v-else
          variant="ghost"
          size="xs"
          class="ml-auto"
          data-testid="aiAssistant.panel.close"
          @click="assistant?.closeExplain()"
        >
          {{ t('aiAssistant.panel.close') }}
        </CommonButton>
      </div>
      <div class="grid min-h-0 flex-1 content-start gap-3 overflow-auto p-3" :data-phase="state.phase">
        <details class="text-xs">
          <summary class="text-text-2 cursor-pointer" data-testid="aiAssistant.panel.statement">
            {{ t('aiAssistant.panel.statement') }}
          </summary>
          <pre class="mt-1 font-mono whitespace-pre-wrap">{{ state.sql }}</pre>
        </details>
        <div
          v-if="busy"
          class="text-text-2 flex items-center gap-2 text-xs"
          role="status"
          data-testid="aiAssistant.panel.status"
        >
          <CommonSpinner class="size-3.5" aria-hidden="true" />
          {{ state.phase === 'writing' ? t('aiAssistant.ask.writing') : t('aiAssistant.ask.preparing') }}
        </div>
        <BlockedNotice v-if="state.phase === 'blocked' && state.blocked" :reason="state.blocked" />
        <p
          v-if="failure"
          class="text-destructive text-sm"
          role="alert"
          data-testid="aiAssistant.panel.failure"
        >
          {{ failure }}
        </p>
        <section
          v-for="(section, index) in sections"
          :key="index"
          class="border-line-faint grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-t pt-3 first-of-type:border-t-0 first-of-type:pt-0"
          :data-testid="`aiAssistant.panel.section.${index}`"
        >
          <CommonIconTile :size="30" applet="code" class="row-span-2"
            ><MessageSquareText aria-hidden="true"
          /></CommonIconTile>
          <h3
            v-if="section.title"
            class="m-0 text-sm font-semibold"
            :data-testid="`aiAssistant.panel.section.${index}.title`"
          >
            {{ section.title }}
          </h3>
          <AnswerText
            :text="section.body"
            class="text-text-2"
            :class="section.title ? '' : 'col-start-2'"
            :testid="`aiAssistant.panel.section.${index}.body`"
          />
        </section>
        <p
          v-if="state.phase === 'cancelled'"
          class="text-text-2 text-xs"
          data-testid="aiAssistant.panel.cancelled"
        >
          {{ t('aiAssistant.panel.cancelled') }}
        </p>
        <p v-if="state.truncated" class="text-text-2 text-xs" data-testid="aiAssistant.panel.truncated">
          {{ t('aiAssistant.panel.truncated') }}
        </p>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import {
  CommonBadge,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import type { AiContextPart } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { useShell } from '#app/shell/use-shell';
import { useAssistant } from '../composables/assistant';

// What is sent to the AI (WP 5.17 plan §3.3.4, AI-4; security row 4): the provider and host, each part with its size,
// and the exact `system` and `user` text the core will send for this context, as text only. It shows before the first
// send for a connection and provider host, before every request with rows, and from the context chip.
const assistant = useAssistant();
const { t } = useI18n();
const shell = useShell();

const review = computed(() => assistant?.review.value ?? null);
const preview = computed(() => review.value?.preview ?? null);

const sizeFormat = (unit: 'byte' | 'kilobyte') =>
  new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 });
const size = (bytes: number): string =>
  bytes < 1024 ? sizeFormat('byte').format(bytes) : sizeFormat('kilobyte').format(bytes / 1024);

const where = computed(() => {
  const value = preview.value;
  if (!value?.provider) return '';
  return t(value.provider.local ? 'aiAssistant.context.toLocal' : 'aiAssistant.context.to', {
    provider: visibleControls(value.provider.name),
    host: visibleControls(value.provider.host),
    model: visibleControls(value.model ?? ''),
  });
});

/** A part's line: its name, size, how many tables or rows it holds, and whether it was cut. */
function partLabel(part: AiContextPart): string {
  return [
    t(`aiAssistant.context.part.${part.kind}`),
    size(part.bytes),
    ...(part.count === null ? [] : [t('aiAssistant.context.count', { count: part.count }, part.count)]),
    ...(part.truncated ? [t('aiAssistant.context.truncated')] : []),
  ].join(' · ');
}

function answer(send: boolean): void {
  review.value?.answer(send);
}
function openPolicy(): void {
  answer(false);
  void shell.commands.execute('settings.open', { section: 'ai' }).catch(() => undefined);
}
</script>

<template>
  <CommonDialog :open="review !== null" @update:open="(open: boolean) => !open && answer(false)">
    <CommonDialogContent
      v-if="review && preview"
      class="flex max-h-[85vh] flex-col sm:max-w-3xl"
      :data-mode="review.mode"
      data-testid="aiAssistant.context.dialog"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('aiAssistant.context.title') }}</CommonDialogTitle>
        <CommonDialogDescription class="text-text" data-testid="aiAssistant.context.where">{{
          where
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div class="grid min-h-0 gap-3 overflow-auto text-sm">
        <p data-testid="aiAssistant.context.data">{{ t('aiAssistant.context.data') }}</p>
        <section class="grid gap-1">
          <h3 class="text-xs font-medium">{{ t('aiAssistant.context.parts') }}</h3>
          <ul class="flex flex-wrap gap-1.5" data-testid="aiAssistant.context.parts">
            <li
              v-for="part in preview.parts"
              :key="part.kind"
              :data-testid="`aiAssistant.context.part.${part.kind}`"
            >
              <CommonBadge variant="outline">{{ partLabel(part) }}</CommonBadge>
            </li>
          </ul>
          <p class="text-text-2 text-xs" data-testid="aiAssistant.context.tokens">
            {{ t('aiAssistant.context.tokens', { count: preview.estimatedTokens }, preview.estimatedTokens) }}
          </p>
        </section>
        <section class="grid gap-1">
          <h3 class="text-xs font-medium">{{ t('aiAssistant.context.system') }}</h3>
          <pre
            class="border-line bg-surface-1 max-h-40 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap"
            tabindex="0"
            data-testid="aiAssistant.context.system"
            >{{ preview.system }}</pre>
        </section>
        <section class="grid gap-1">
          <h3 class="text-xs font-medium">{{ t('aiAssistant.context.user') }}</h3>
          <pre
            class="border-line bg-surface-1 max-h-72 overflow-auto rounded-md border p-2 font-mono text-xs whitespace-pre-wrap"
            tabindex="0"
            data-testid="aiAssistant.context.user"
            >{{ preview.user }}</pre>
        </section>
      </div>
      <CommonDialogFooter class="items-center">
        <CommonButton
          variant="ghost"
          class="mr-auto"
          data-testid="aiAssistant.context.policy"
          @click="openPolicy"
        >
          {{ t('aiAssistant.context.policy') }}
        </CommonButton>
        <template v-if="review.mode === 'send'">
          <CommonButton variant="secondary" data-testid="aiAssistant.context.cancel" @click="answer(false)">
            {{ t('aiAssistant.context.cancel') }}
          </CommonButton>
          <CommonButton data-testid="aiAssistant.context.send" @click="answer(true)">
            {{ t('aiAssistant.context.send') }}
          </CommonButton>
        </template>
        <CommonButton
          v-else
          variant="secondary"
          data-testid="aiAssistant.context.close"
          @click="answer(false)"
        >
          {{ t('aiAssistant.context.close') }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

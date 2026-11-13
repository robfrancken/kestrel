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
  CommonChip,
  CommonIconTile,
  CommonMoreFold,
} from '@suite/ui-kit';
import { ExternalLink, Eye, ShieldCheck } from '@lucide/vue';
import type { AiContextPart } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { useShell } from '#app/shell/use-shell';
import { useAssistant } from '../composables/assistant';

// What is sent to the AI (WP 5.17 plan §3.3.4, AI-4; security row 4): the provider and host, each part with its size,
// and the exact `system` and `user` text the core will send for this context, as text only. It shows before the first
// send for a connection and provider host, before every request with rows, and from the context chip. UI-27 (board
// NebAISent): a tile, the provider, host and model as chips, the parts as badges (rows in amber), the message in mono
// with the instructions folded, and a line saying when it asks.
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

/** Rows are the part to look at twice: amber; the rest blue. */
const toneOf = (part: AiContextPart) => (part.kind === 'rows' ? ('warning' as const) : ('info' as const));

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
      <CommonDialogHeader class="flex-row items-start gap-3">
        <CommonIconTile :size="40" tone="info"><Eye aria-hidden="true" /></CommonIconTile>
        <div class="flex min-w-0 flex-col gap-1.5">
          <CommonDialogTitle>{{ t('aiAssistant.context.title') }}</CommonDialogTitle>
          <CommonDialogDescription class="sr-only" data-testid="aiAssistant.context.where">{{
            where
          }}</CommonDialogDescription>
          <div v-if="preview.provider" class="flex flex-wrap gap-1.5" aria-hidden="true">
            <CommonChip translate="no">{{ visibleControls(preview.provider.name) }}</CommonChip>
            <CommonChip mono translate="no">{{ visibleControls(preview.provider.host) }}</CommonChip>
            <CommonChip v-if="preview.model" translate="no">{{ visibleControls(preview.model) }}</CommonChip>
          </div>
        </div>
      </CommonDialogHeader>
      <div class="grid min-h-0 gap-3 overflow-auto text-sm">
        <ul
          class="m-0 flex list-none flex-wrap gap-1.5 p-0"
          :aria-label="t('aiAssistant.context.parts')"
          data-testid="aiAssistant.context.parts"
        >
          <li
            v-for="part in preview.parts"
            :key="part.kind"
            :data-testid="`aiAssistant.context.part.${part.kind}`"
          >
            <CommonBadge :tone="toneOf(part)">{{ partLabel(part) }}</CommonBadge>
          </li>
          <li>
            <CommonBadge tone="success">{{ t('aiAssistant.context.noPasswords') }}</CommonBadge>
          </li>
        </ul>
        <p class="text-text-2 m-0 text-xs" data-testid="aiAssistant.context.data">
          {{ t('aiAssistant.context.data') }}
        </p>
        <section class="grid gap-1" :aria-label="t('aiAssistant.context.user')">
          <pre
            class="bg-neutral-soft text-text m-0 max-h-72 overflow-auto rounded-[12px] p-3 font-mono text-xs whitespace-pre-wrap"
            tabindex="0"
            data-testid="aiAssistant.context.user"
            >{{ preview.user }}</pre>
        </section>
        <CommonMoreFold :label="t('aiAssistant.context.system')" data-testid="aiAssistant.context.systemFold">
          <pre
            class="bg-neutral-soft text-text m-0 max-h-40 overflow-auto rounded-[12px] p-3 font-mono text-xs whitespace-pre-wrap"
            tabindex="0"
            data-testid="aiAssistant.context.system"
            >{{ preview.system }}</pre>
        </CommonMoreFold>
        <p class="text-text-3 m-0 flex items-center gap-1.5 text-xs" data-testid="aiAssistant.context.tokens">
          <ShieldCheck class="size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ t('aiAssistant.context.when') }}</span>
          <span class="ml-auto">{{
            t('aiAssistant.context.tokens', { count: preview.estimatedTokens }, preview.estimatedTokens)
          }}</span>
        </p>
      </div>
      <CommonDialogFooter class="items-center">
        <CommonButton
          variant="ghost"
          class="mr-auto"
          data-testid="aiAssistant.context.policy"
          @click="openPolicy"
        >
          <ExternalLink aria-hidden="true" />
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

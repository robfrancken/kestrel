<script setup lang="ts">
import { Eye } from '@lucide/vue';
import type { AiContextPreview } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// The context chip (WP 5.17 plan §3.7.2, `ai.viewContext`): opens what is (or would be) sent, as text.
// `blocked`: why the chip is disabled, or null when it isn't (UI clarity).
defineProps<{ preview: AiContextPreview | null; blocked?: string | null; testid: string }>();
const { t } = useI18n();
const shell = useShell();
const view = (): void => void shell.commands.execute('ai.viewContext').catch(() => undefined);
</script>

<template>
  <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
  <span
    class="inline-flex"
    :title="blocked ?? undefined"
    :tabindex="blocked ? 0 : undefined"
    :data-testid="`${testid}.reason`"
  >
    <CommonButton
      variant="outline"
      size="xs"
      :disabled="!!blocked"
      :title="t('aiAssistant.chip.view')"
      :data-testid="testid"
      @click="view"
    >
      <Eye aria-hidden="true" />
      {{
        preview && preview.blocked === null
          ? t('aiAssistant.chip.tokens', { count: preview.estimatedTokens }, preview.estimatedTokens)
          : t('aiAssistant.chip.label')
      }}
    </CommonButton>
  </span>
</template>

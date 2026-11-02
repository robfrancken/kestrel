<script setup lang="ts">
import type { AiBlocked } from '@suite/contracts';
import { CommonAlert, CommonAlertDescription, CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// Why the assistant can't send (WP 5.17 plan §3.7.2): the reason in words, and Open Settings → AI where the user can
// change it there.
const props = defineProps<{ reason: AiBlocked }>();
const { t } = useI18n();
const shell = useShell();

const settable = computed(() => props.reason !== 'protectedRows');
const openSettings = (): void =>
  void shell.commands.execute('settings.open', { section: 'ai' }).catch(() => undefined);
</script>

<template>
  <CommonAlert :data-reason="reason" data-testid="aiAssistant.blocked">
    <CommonAlertDescription class="grid gap-2">
      <p data-testid="aiAssistant.blocked.reason">{{ t(`aiAssistant.blocked.${reason}`) }}</p>
      <CommonButton
        v-if="settable"
        variant="outline"
        size="sm"
        class="w-fit"
        data-testid="aiAssistant.blocked.openSettings"
        @click="openSettings"
      >
        {{ t('aiAssistant.blocked.openSettings') }}
      </CommonButton>
    </CommonAlertDescription>
  </CommonAlert>
</template>

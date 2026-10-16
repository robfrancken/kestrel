<script setup lang="ts">
import { CircleHelp } from '@lucide/vue';
import { CommonButton, CommonPopover, CommonPopoverContent, CommonPopoverTrigger } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { LEVELS, levelKey } from '../composables/levels';

// "How safe mode works" (WP 2.6 item 6): one line per level.
const open = defineModel<boolean>('open', { default: false });
const { t } = useI18n();
</script>

<template>
  <CommonPopover v-model:open="open">
    <CommonPopoverTrigger as-child>
      <CommonButton
        variant="ghost"
        size="icon-xs"
        :aria-label="t('safety.help.title')"
        :title="t('safety.help.title')"
        data-testid="safety.status.help"
      >
        <CircleHelp aria-hidden="true" />
      </CommonButton>
    </CommonPopoverTrigger>
    <CommonPopoverContent class="w-80 text-xs" side="top" align="end" data-testid="safety.help">
      <p class="text-text-3 mb-2 text-caption font-semibold tracking-[0.06em] uppercase">
        {{ t('safety.help.title') }}
      </p>
      <dl class="grid gap-1.5">
        <div v-for="level in LEVELS" :key="level" data-testid="safety.help.level">
          <dt class="font-medium">{{ t(levelKey(level)) }}</dt>
          <dd class="text-text-2">{{ t(`safety.help.${level}`) }}</dd>
        </div>
      </dl>
      <p class="text-text-2 mt-2">{{ t('safety.help.production') }}</p>
    </CommonPopoverContent>
  </CommonPopover>
</template>

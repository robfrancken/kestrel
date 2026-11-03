<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';

// One of the applet's empty states (deploy applet design §4.2): one sentence, at most one primary action and its keycap.
// A disabled action says why under it (`reason`; UI clarity, pass 2).
defineProps<{
  state: string;
  title: string;
  description?: string;
  action?: string;
  commandId?: string;
  disabled?: boolean;
  reason?: string | null;
}>();
defineEmits<{ action: [] }>();
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <EmptyState :title="title" :description="description" :data-testid="`deploy.empty.${state}`">
      <div v-if="action" class="flex items-center justify-center gap-2.5">
        <CommonButton
          :disabled="disabled"
          :disabled-reason="disabled ? reason : null"
          :data-testid="`deploy.empty.${state}.action`"
          @click="$emit('action')"
          >{{ action }}</CommonButton
        >
        <ShortcutHint v-if="commandId" :command-id="commandId" />
      </div>
      <p
        v-if="action && disabled && reason"
        class="text-text-3 mt-2 text-xs"
        :data-testid="`deploy.empty.${state}.disabledReason`"
      >
        {{ reason }}
      </p>
    </EmptyState>
  </div>
</template>

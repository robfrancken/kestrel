<script setup lang="ts">
import { appletName } from '@suite/brand';
import { Rocket } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';

// One of the applet's empty states (deploy applet design §4.2): one sentence, at most one primary action and its keycap.
// An action that is off says why under it and on itself (`reason`; UI clarity, pass 2, and the disabledReason rollout).
// The applet's first screens (no Project, no environment) are `size` "page", led by the applet's tile and name, as
// every applet's first screen is (board PatEmpty); a problem inside an environment's page keeps the panel size.
defineProps<{
  state: string;
  size?: 'page' | 'panel';
  title: string;
  description?: string;
  action?: string;
  commandId?: string;
  /** Why the action is off; null or unset while it's on. */
  reason?: string | null;
}>();
defineEmits<{ action: [] }>();
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <EmptyState
      :size="size"
      :title="title"
      :description="description"
      :eyebrow="size === 'page' ? appletName('deploy') : undefined"
      :data-testid="`deploy.empty.${state}`"
    >
      <template v-if="size === 'page'" #icon><Rocket aria-hidden="true" /></template>
      <div v-if="action" class="flex items-center gap-2.5">
        <CommonButton
          :disabled-reason="reason"
          :data-testid="`deploy.empty.${state}.action`"
          @click="$emit('action')"
          >{{ action }}</CommonButton
        >
        <ShortcutHint v-if="commandId" :command-id="commandId" />
      </div>
      <p
        v-if="action && reason"
        class="text-text-3 mt-2 text-xs"
        :data-testid="`deploy.empty.${state}.disabledReason`"
      >
        {{ reason }}
      </p>
    </EmptyState>
  </div>
</template>

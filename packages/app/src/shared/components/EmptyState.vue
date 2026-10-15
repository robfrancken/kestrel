<script setup lang="ts">
import {
  CommonButton,
  CommonEmpty,
  CommonEmptyContent,
  CommonEmptyDescription,
  CommonEmptyHeader,
  CommonEmptyTitle,
} from '@suite/ui-kit';
import { computed, inject } from 'vue';

import { SHELL_KEY } from '#app/shell/use-shell';
import ShortcutHint from './ShortcutHint.vue';

// One sentence saying what belongs here (spec 03 §8) and, at most, the single best next action (design-language design
// §3 item 7): a primary button that runs a command, followed by its shortcut, hidden while the command can't run. No
// illustration. Older callers still put their actions in the default slot.
const props = defineProps<{
  title: string;
  description?: string;
  action?: { label: string; commandId: string };
}>();
const shell = inject(SHELL_KEY, null);
const action = computed(() =>
  props.action && shell?.commands.enabled(props.action.commandId) ? props.action : null,
);

function run(commandId: string): void {
  void shell?.commands.execute(commandId).catch(() => undefined);
}
</script>

<template>
  <CommonEmpty class="h-full" data-testid="shared.emptyState">
    <CommonEmptyHeader>
      <CommonEmptyTitle class="text-title">{{ title }}</CommonEmptyTitle>
      <CommonEmptyDescription v-if="description" class="text-text-2">{{
        description
      }}</CommonEmptyDescription>
    </CommonEmptyHeader>
    <CommonEmptyContent v-if="action" class="flex-row justify-center gap-2.5">
      <CommonButton data-testid="shared.emptyState.action" @click="run(action.commandId)">
        {{ action.label }}
      </CommonButton>
      <ShortcutHint :command-id="action.commandId" />
    </CommonEmptyContent>
    <slot />
  </CommonEmpty>
</template>

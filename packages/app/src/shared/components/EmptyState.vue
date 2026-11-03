<script setup lang="ts">
import {
  CommonButton,
  CommonEmpty,
  CommonEmptyContent,
  CommonEmptyDescription,
  CommonEmptyHeader,
  CommonEmptyTitle,
} from '@suite/ui-kit';
import type { SuiteError } from '@suite/contracts';
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';

import { SHELL_KEY } from '#app/shell/use-shell';
import ErrorBlock from './ErrorBlock.vue';
import ShortcutHint from './ShortcutHint.vue';

// One sentence saying what belongs here (spec 03 §8) and, at most, the single best next action (design-language design
// §3 item 7): a primary button that runs a command, followed by its shortcut, hidden while the command can't run. No
// illustration. Older callers still put their actions in the default slot. A list can be empty for three reasons, and
// each gets its own next step: nothing yet (the action), filtered out (`clear` adds Clear filters), or couldn't load
// (`error` shows the error and `retry` adds Retry, in place of the action).
const props = defineProps<{
  title: string;
  description?: string;
  action?: { label: string; commandId: string };
  clear?: () => void;
  error?: SuiteError | null;
  retry?: () => void;
}>();
const shell = inject(SHELL_KEY, null);
const { t } = useI18n();
const action = computed(() =>
  props.action && !props.error && shell?.commands.enabled(props.action.commandId) ? props.action : null,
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
    <CommonEmptyContent v-if="error" class="max-w-md text-left">
      <ErrorBlock :error="error" />
    </CommonEmptyContent>
    <CommonEmptyContent v-if="action || clear || (error && retry)" class="flex-row justify-center gap-2.5">
      <CommonButton v-if="error && retry" data-testid="shared.emptyState.retry" @click="retry()">
        {{ t('shell.emptyState.retry') }}
      </CommonButton>
      <CommonButton
        v-if="clear"
        :variant="action ? 'outline' : 'default'"
        data-testid="shared.emptyState.clearFilters"
        @click="clear()"
      >
        {{ t('shell.emptyState.clearFilters') }}
      </CommonButton>
      <template v-if="action">
        <CommonButton data-testid="shared.emptyState.action" @click="run(action.commandId)">
          {{ action.label }}
        </CommonButton>
        <ShortcutHint :command-id="action.commandId" />
      </template>
    </CommonEmptyContent>
    <slot />
  </CommonEmpty>
</template>

<script setup lang="ts">
import { CommonButton, CommonEmptyState } from '@suite/ui-kit';
import type { SuiteError } from '@suite/contracts';
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';

import { SHELL_KEY } from '#app/shell/use-shell';
import ErrorNotice from './ErrorNotice.vue';
import ShortcutHint from './ShortcutHint.vue';

// One sentence saying what belongs here (spec 03 §8) and, at most, the single best next action (design-language design
// §3 item 7): a primary button that runs a command, followed by its shortcut, hidden while the command can't run. No
// illustration. It is laid out as the kit's empty state (UI-14, board "Empty states": a short heading, the sentence,
// the action). Older callers still put their actions in the default slot. A list can be empty for three reasons, and
// each gets its own next step: nothing yet (the action), filtered out (`clear` adds Clear filters), or couldn't load
// (`error`: one notice that says what failed and why, with Retry as its action; board "Errors"). An applet's landing
// page passes `size` "page" for the board's larger heading; panels and tabs keep the smaller one. One inline in a page's
// flow, under its title, passes `align` "start" to keep to the title's edge (the kit's empty state centres otherwise).
// An applet's first screen leads with its tile (the `icon` slot) and its name (`eyebrow`), as board PatEmpty draws it.
const props = defineProps<{
  size?: 'page' | 'panel';
  align?: 'center' | 'start';
  eyebrow?: string;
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
  <div v-if="error" class="flex h-full flex-col justify-center p-7" data-testid="shared.emptyState">
    <ErrorNotice :error="error" :title="title">
      <template v-if="retry" #action>
        <CommonButton variant="outline" data-testid="shared.emptyState.retry" @click="retry()">
          {{ t('shell.emptyState.retry') }}
        </CommonButton>
      </template>
    </ErrorNotice>
  </div>
  <CommonEmptyState
    v-else
    :title="title"
    :size="size ?? 'panel'"
    :align="align ?? 'center'"
    :eyebrow="eyebrow"
    data-testid="shared.emptyState"
  >
    <template v-if="$slots.icon" #icon><slot name="icon" /></template>
    <template v-if="description" #default>{{ description }}</template>
    <template v-if="action || clear || $slots.default" #actions>
      <template v-if="action">
        <CommonButton data-testid="shared.emptyState.action" @click="run(action.commandId)">
          {{ action.label }}
        </CommonButton>
        <ShortcutHint :command-id="action.commandId" />
      </template>
      <CommonButton
        v-if="clear"
        variant="secondary"
        data-testid="shared.emptyState.clearFilters"
        @click="clear()"
      >
        {{ t('shell.emptyState.clearFilters') }}
      </CommonButton>
      <slot />
    </template>
  </CommonEmptyState>
</template>

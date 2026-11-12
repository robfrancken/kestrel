<script setup lang="ts">
import { Ellipsis } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { explainState, type LensQuery } from '#app/shared/lens';
import { canHandOff } from '../explain/handoff';

// A query's ⋯ menu (query-lens design §8): Explain and Open in the database applet, through their commands, and Copy SQL
// and Copy values. Explain shows only for a statement with a plan and is off, with the reason, when the values can't be
// filled in. Without the database applet both are hidden.
const props = defineProps<{ runId: string; query: LensQuery; testId: string }>();
const { t } = useI18n();
const shell = useShell();

const event = computed(() => props.query.event);
const explain = computed(() =>
  canHandOff('explain', event.value.driver) ? explainState(event.value) : null,
);
const canOpen = computed(() => canHandOff('open', event.value.driver));
const values = computed(() => JSON.stringify(event.value.bindings));

function run(command: string, args: unknown): void {
  void shell.commands.execute(command, args).catch(() => undefined);
}

async function copy(text: string, title: string): Promise<void> {
  await shell.platform.clipboard.writeText(text);
  shell.toasts.show({ kind: 'success', title: t(title) });
}
</script>

<template>
  <CommonDropdownMenu>
    <CommonDropdownMenuTrigger as-child>
      <CommonButton
        size="icon-xs"
        variant="ghost"
        class="text-text-3 shrink-0"
        :aria-label="t('code.queries.actions', { n: query.index + 1 })"
        :title="t('code.queries.actions', { n: query.index + 1 })"
        :data-testid="`${testId}.menu`"
      >
        <Ellipsis class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="end" class="max-w-80">
      <CommonDropdownMenuItem
        v-if="explain !== null"
        :disabled="explain !== 'on'"
        class="grid gap-0.5"
        :data-testid="`${testId}.explain`"
        @select="run('code.explainInDatabase', { payload: { runId, queryIndex: query.index } })"
      >
        <span>{{ t('code.queries.explain') }}</span>
        <span v-if="explain !== 'on'" class="text-text-3 text-xs" :data-testid="`${testId}.explain.reason`">{{
          t(`code.explain.off.${explain}`)
        }}</span>
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        v-if="canOpen"
        :data-testid="`${testId}.open`"
        @select="run('code.openInDatabase', { runId, queryIndex: query.index })"
        >{{ t('code.queries.open') }}</CommonDropdownMenuItem
      >
      <CommonDropdownMenuSeparator v-if="explain !== null || canOpen" />
      <CommonDropdownMenuItem
        :data-testid="`${testId}.copySql`"
        @select="copy(event.sql, 'code.queries.copiedSql')"
        >{{ t('code.queries.copySql') }}</CommonDropdownMenuItem
      >
      <CommonDropdownMenuItem
        v-if="event.bindings.length > 0"
        :data-testid="`${testId}.copyValues`"
        @select="copy(values, 'code.queries.copiedValues')"
        >{{ t('code.queries.copyValues') }}</CommonDropdownMenuItem
      >
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>

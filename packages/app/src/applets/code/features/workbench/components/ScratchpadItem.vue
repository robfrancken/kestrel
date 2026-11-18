<script setup lang="ts">
import type { CodeScratchpadRef } from '@suite/contracts';
import { Ellipsis, SquareTerminal } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// One scratchpad in the sidebar (run-code design §6; UI design pass v2, board "ComRun"): its icon and name, the open one
// raised in white; click to open it. A personal one has Rename…, Delete… and, in a Project, Save to the Project folder
// as a file (which writes the file and commits nothing); a shared one is a file in the Project folder, marked shared (it
// saves only on Save). The row spans the panel, the open one's raised fill too: a personal one's ··· sits over its right
// end, shown on hover, rather than beside it (maintainer, 2026-11-15).
const props = defineProps<{
  scratchpadRef: CodeScratchpadRef;
  name: string;
  /** The open tab shows it. */
  active: boolean;
  /** A personal scratchpad of a Project. */
  inProject?: boolean;
  testId: string;
}>();
const { t } = useI18n();
const shell = useShell();

function run(commandId: string, args: unknown): void {
  void shell.commands.execute(commandId, args).catch(() => undefined);
}
const id = (): string => (props.scratchpadRef.source === 'personal' ? props.scratchpadRef.scratchpadId : '');
</script>

<template>
  <li class="group relative flex items-center">
    <button
      type="button"
      class="focus-visible:ring-ring flex h-[34px] min-w-0 flex-1 items-center gap-[9px] rounded-[9px] pl-2.5 text-left outline-none focus-visible:ring-2"
      :class="[
        active
          ? 'bg-background text-text font-medium shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)] dark:bg-surface-3'
          : 'text-text-2 hover:bg-surface-3 hover:text-text',
        scratchpadRef.source === 'personal' ? 'pr-8' : 'pr-1',
      ]"
      :aria-current="active ? 'true' : undefined"
      :data-testid="testId"
      @click="run('code.openScratchpad', { ref: scratchpadRef })"
    >
      <SquareTerminal
        class="size-[15px] shrink-0"
        :class="active ? 'text-accent-strong' : 'text-text-3'"
        aria-hidden="true"
      />
      <span class="min-w-0 flex-1 truncate" :title="name" :data-testid="`${testId}.name`">{{ name }}</span>
      <CommonBadge
        v-if="scratchpadRef.source === 'shared'"
        variant="outline"
        class="text-text-3 h-4 px-1 text-[10px] font-normal"
        :title="t('code.sidebar.sharedBadgeHint')"
        :data-testid="`${testId}.readOnly`"
        >{{ t('code.sidebar.sharedBadge') }}</CommonBadge
      >
    </button>
    <CommonDropdownMenu v-if="scratchpadRef.source === 'personal'">
      <CommonDropdownMenuTrigger as-child>
        <CommonButton
          size="icon-xs"
          variant="ghost"
          class="text-text-3 absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          :aria-label="t('code.sidebar.actions', { name })"
          :title="t('code.sidebar.actions', { name })"
          :data-testid="`${testId}.menu`"
        >
          <Ellipsis class="size-3.5" aria-hidden="true" />
        </CommonButton>
      </CommonDropdownMenuTrigger>
      <CommonDropdownMenuContent align="end">
        <CommonDropdownMenuItem
          :data-testid="`${testId}.open`"
          @select="run('code.openScratchpad', { ref: scratchpadRef })"
          >{{ t('code.sidebar.open') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          :data-testid="`${testId}.rename`"
          @select="run('code.renameScratchpad', { id: id() })"
          >{{ t('code.sidebar.rename') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          v-if="inProject"
          :title="t('code.sidebar.shareHint')"
          :data-testid="`${testId}.saveToRepository`"
          @select="run('code.saveToRepository', { id: id() })"
          >{{ t('code.command.saveToRepository') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuSeparator />
        <CommonDropdownMenuItem
          variant="destructive"
          :data-testid="`${testId}.delete`"
          @select="run('code.deleteScratchpad', { id: id() })"
          >{{ t('code.sidebar.delete') }}</CommonDropdownMenuItem
        >
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
  </li>
</template>

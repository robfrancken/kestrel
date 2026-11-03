<script setup lang="ts">
import type { CodeScratchpadRef } from '@suite/contracts';
import { Ellipsis, FileCode } from '@lucide/vue';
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

// One scratchpad in the sidebar (run-code design §6): click to open it. A personal one has Rename…, Delete… and, in a
// Project, Save to the Project folder as a file (which writes the file and commits nothing); a shared one is a file in the
// Project folder, marked shared (it saves only on Save).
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
    <span
      v-if="active"
      class="bg-selection-bar absolute inset-y-1 left-0 w-[2px] rounded-[2px]"
      aria-hidden="true"
    />
    <button
      type="button"
      class="focus-visible:ring-ring flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--suite-radius-control)] pr-1 pl-3 text-left text-xs outline-none focus-visible:ring-2"
      :class="
        active ? 'bg-accent-soft text-text font-medium' : 'text-text-2 hover:bg-surface-3 hover:text-text'
      "
      :aria-current="active ? 'true' : undefined"
      :data-testid="testId"
      @click="run('code.openScratchpad', { ref: scratchpadRef })"
    >
      <FileCode class="text-text-3 size-[13px] shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate" :data-testid="`${testId}.name`">{{ name }}</span>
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
          class="text-text-3 mr-1 shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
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

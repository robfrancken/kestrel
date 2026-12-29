<script setup lang="ts">
import { appletName } from '@suite/brand';
import type { CodeScratchpadRef } from '@suite/contracts';
import { SquareTerminal } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useShell } from '#app/shell/use-shell';
import { personalRef, useScratchpadsStore } from '../stores/scratchpads';

// What the workbench shows with nothing open (run-code design §6): one sentence, New scratchpad, and the scratchpads
// changed last. With none of your own, the Project's shared ones are offered in their place; with none at all, it is
// the applet's first screen as board PatEmpty draws every applet's: its tile and name, the heading, New scratchpad.
const RECENT = 5;
const { t } = useI18n();
const shell = useShell();
const scratchpads = useScratchpadsStore();
const mine = computed(() => scratchpads.listed.length > 0);
// The core lists your own most recently changed first.
const offered = computed((): { ref: CodeScratchpadRef; name: string; testId: string }[] =>
  mine.value
    ? scratchpads.listed.slice(0, RECENT).map((pad) => ({
        ref: personalRef(pad.id),
        name: pad.name,
        testId: `code.welcome.recent.${pad.id}`,
      }))
    : scratchpads.list.shared.slice(0, RECENT).map((file) => ({
        ref: { source: 'shared', projectId: file.projectId, fileName: file.fileName },
        name: file.fileName,
        testId: `code.welcome.shared.${file.fileName}`,
      })),
);
// With a Project chosen, a scratchpad runs in its environment rather than as plain PHP.
const description = computed(() =>
  scratchpads.projectId !== null ? 'code.welcome.descriptionProject' : 'code.welcome.description',
);

function open(ref: CodeScratchpadRef): void {
  void shell.commands.execute('code.openScratchpad', { ref }).catch(() => undefined);
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="code.welcome">
    <!-- One block, centred while it fits, so Recent stays under the empty state rather than at the pane's foot; with
         Recent under it, the empty state keeps to the list's left edge. -->
    <div class="my-auto">
      <EmptyState
        size="page"
        :align="offered.length > 0 ? 'start' : 'center'"
        :title="t(offered.length > 0 ? 'code.welcome.title' : 'code.welcome.none')"
        :description="offered.length > 0 ? t(description) : undefined"
        :eyebrow="offered.length > 0 ? undefined : appletName('code')"
        :action="{ label: t('code.command.newScratchpad'), commandId: 'code.newScratchpad' }"
      >
        <template v-if="offered.length === 0" #icon><SquareTerminal aria-hidden="true" /></template>
      </EmptyState>
      <section
        v-if="offered.length > 0"
        class="grid w-full max-w-xs gap-1 px-5"
        :data-testid="mine ? 'code.welcome.recent' : 'code.welcome.shared'"
      >
        <h2 class="text-text-3 px-2 text-xs font-medium">
          {{ t(mine ? 'code.welcome.recent' : 'code.sidebar.shared') }}
        </h2>
        <ul class="grid gap-0.5">
          <li v-for="pad in offered" :key="pad.testId">
            <CommonButton
              variant="ghost"
              size="sm"
              class="text-text-2 w-full justify-start"
              :translate="mine ? undefined : 'no'"
              :data-testid="pad.testId"
              @click="open(pad.ref)"
              >{{ pad.name }}</CommonButton
            >
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

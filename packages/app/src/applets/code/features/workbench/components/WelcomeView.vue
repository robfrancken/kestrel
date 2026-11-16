<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useShell } from '#app/shell/use-shell';
import { personalRef, useScratchpadsStore } from '../stores/scratchpads';

// What the workbench shows with nothing open (run-code design §6): one sentence, New scratchpad, and the scratchpads
// changed last. With none yet, it is the board's empty state (UI-14, "Empty states": No scratchpads yet).
const RECENT = 5;
const { t } = useI18n();
const shell = useShell();
const scratchpads = useScratchpadsStore();
// The core lists them most recently changed first.
const recent = computed(() => scratchpads.listed.slice(0, RECENT));
// With a Project chosen, a scratchpad runs in its environment rather than as plain PHP.
const description = computed(() =>
  recent.value.length === 0
    ? 'code.welcome.noneHelp'
    : scratchpads.projectId === null
      ? 'code.welcome.description'
      : 'code.welcome.descriptionProject',
);

function open(id: string): void {
  void shell.commands.execute('code.openScratchpad', { ref: personalRef(id) }).catch(() => undefined);
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="code.welcome">
    <!-- One block, centred while it fits, so Recent stays under the empty state rather than at the pane's foot. -->
    <div class="my-auto">
      <EmptyState
        size="page"
        :title="t(recent.length > 0 ? 'code.welcome.title' : 'code.welcome.none')"
        :description="t(description)"
        :action="{ label: t('code.command.newScratchpad'), commandId: 'code.newScratchpad' }"
      />
      <section
        v-if="recent.length > 0"
        class="grid w-full max-w-xs gap-1 px-5"
        data-testid="code.welcome.recent"
      >
        <h2 class="text-text-3 px-2 text-xs font-medium">{{ t('code.welcome.recent') }}</h2>
        <ul class="grid gap-0.5">
          <li v-for="pad in recent" :key="pad.id">
            <CommonButton
              variant="ghost"
              size="sm"
              class="text-text-2 w-full justify-start"
              :data-testid="`code.welcome.recent.${pad.id}`"
              @click="open(pad.id)"
              >{{ pad.name }}</CommonButton
            >
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

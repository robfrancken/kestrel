<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useShell } from '#app/shell/use-shell';
import { personalRef, useScratchpadsStore } from '../stores/scratchpads';

// What the workbench shows with nothing open (run-code design §6): one sentence, New scratchpad, and the scratchpads
// changed last.
const RECENT = 5;
const { t } = useI18n();
const shell = useShell();
const scratchpads = useScratchpadsStore();
// The core lists them most recently changed first.
const recent = computed(() => scratchpads.list.personal.slice(0, RECENT));

function open(id: string): void {
  void shell.commands.execute('code.openScratchpad', { ref: personalRef(id) }).catch(() => undefined);
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="code.welcome">
    <EmptyState
      :title="t('code.welcome.title')"
      :description="t('code.welcome.description')"
      :action="{ label: t('code.command.newScratchpad'), commandId: 'code.newScratchpad' }"
    >
      <section v-if="recent.length > 0" class="mt-4 grid w-full max-w-xs gap-1">
        <h2 class="text-text-3 px-3 text-left text-xs font-medium">{{ t('code.welcome.recent') }}</h2>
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
    </EmptyState>
  </div>
</template>

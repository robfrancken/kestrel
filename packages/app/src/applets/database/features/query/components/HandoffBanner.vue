<script setup lang="ts">
import { X } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { atErrorText, closeHandoff, showPlan } from '../composables/handoff';
import type { QueryTab } from '../composables/tab-controller';

// The banner of a tab a hand-off opened (database.openSqlWithPlan, database.openSqlAtError): what it's for, that nothing
// has run, how many values were or weren't filled in (and why not, when the core said), and for a plan the Show plan
// button, which is the only thing that runs anything. Closed by its × or by Show plan; never saved.
const props = defineProps<{ tab: QueryTab }>();
const { t } = useI18n();
const note = computed(() => props.tab.handoff.value);
const message = computed(() =>
  note.value?.mode === 'plan' ? 'query.handoff.plan' : atErrorText(note.value?.marked === true),
);
</script>

<template>
  <div
    v-if="note"
    class="bg-surface-2 border-line flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-sm"
    role="status"
    data-testid="query.handoff.banner"
  >
    <span class="text-text min-w-0 flex-1">
      {{ t(message) }} {{ t('query.handoff.notRun') }}
      <span v-if="note.unfilled > 0" class="text-text-2 block text-xs" data-testid="query.handoff.unfilled">{{
        t('query.handoff.unfilled', { n: note.unfilled }, note.unfilled)
      }}</span>
      <span
        v-if="(note.filled ?? 0) > 0"
        class="text-text-2 block text-xs"
        data-testid="query.handoff.filled"
        >{{ t('query.handoff.filled', { n: note.filled }, note.filled ?? 0) }}</span
      >
      <span v-if="note.reason" class="text-text-2 block text-xs" data-testid="query.handoff.reason">{{
        t(`query.handoff.reason.${note.reason}`)
      }}</span>
      <span
        v-if="(note.seeded ?? 0) > 0"
        class="text-text-2 block text-xs"
        data-testid="query.handoff.seeded"
        >{{ t('query.handoff.seeded', { n: note.seeded }, note.seeded ?? 0) }}</span
      >
    </span>
    <CommonButton
      v-if="note.mode === 'plan'"
      size="sm"
      data-testid="query.handoff.showPlan"
      @click="void showPlan(tab).catch(() => undefined)"
    >
      {{ t('query.handoff.showPlan') }}
    </CommonButton>
    <CommonButton
      size="icon-sm"
      variant="ghost"
      :aria-label="t('query.handoff.close')"
      :title="t('query.handoff.close')"
      data-testid="query.handoff.close"
      @click="closeHandoff(tab)"
    >
      <X class="size-4" aria-hidden="true" />
    </CommonButton>
  </div>
</template>

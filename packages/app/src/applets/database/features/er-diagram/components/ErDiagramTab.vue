<script setup lang="ts">
import {
  CommonButton,
  CommonCard,
  CommonNotice,
  CommonResizableHandle,
  CommonResizablePanel,
  CommonResizablePanelGroup,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { createSession } from '../composables/session';
import { useErDiagramStore } from '../stores/diagram';
import type { ErDiagramPayload } from '../types';
import DiagramCanvas from './DiagramCanvas.vue';
import DiagramControls from './DiagramControls.vue';
import DiagramToolbar from './DiagramToolbar.vue';
import TableDetails from './TableDetails.vue';
import TableList from './TableList.vue';
import TablePicker from './TablePicker.vue';

// The ER diagram tab (WP 5.8 plan §2.6, §2.10; UI-15, board NebER): the page header, then the table list, the canvas and the focused table's
// details, or the state the diagram is in: counting and reading (with Cancel), an empty schema, one too big to draw
// whole (the picker), cancelled, failed (with Retry). A notice says when the schema changed since; the zoom, Fit and
// Re-layout float at the bottom right.
const props = defineProps<{ tab: { id: string; connectionId: string | null; payload: ErDiagramPayload } }>();
const { t } = useI18n();
const shell = useShell();
const session = useErDiagramStore().ensure(props.tab.id, () =>
  createSession(shell, {
    id: props.tab.id,
    connectionId: props.tab.connectionId ?? '',
    payload: props.tab.payload,
  }),
);
const { status, count, error, changed, payload } = session;

onMounted(() => {
  // A tab restored, or opened, loads its diagram; one already loaded (another window's) keeps it.
  if (session.model.value === null && status.value !== 'tooMany' && status.value !== 'empty')
    void session.load();
});

const busy = computed(() => ['counting', 'reading', 'layingOut'].includes(status.value));
const progress = computed(() => {
  if (status.value === 'counting') return t('erDiagram.progress.counting');
  if (status.value === 'reading')
    return payload.value.mode === 'related'
      ? t('erDiagram.progress.readingRelated')
      : t('erDiagram.progress.reading', { n: count.value.toLocaleString() }, count.value);
  const n = session.model.value?.tables.length ?? 0;
  return t('erDiagram.progress.layingOut', { n: n.toLocaleString() }, n);
});
const announced = computed(() => {
  if (status.value !== 'ready') return busy.value ? progress.value : '';
  const n = session.model.value?.tables.length ?? 0;
  return t('erDiagram.announce.ready', { n }, n);
});
const canCreate = computed(() => shell.commands.exists('structure.createTable'));

function createTable(): void {
  void shell.commands.execute('structure.createTable', {
    database: payload.value.database,
    schema: payload.value.schema,
  });
}
</script>

<template>
  <div class="relative flex h-full min-h-0 flex-col" data-testid="erDiagram.root" :data-status="status">
    <DiagramToolbar :session="session" />
    <CommonNotice v-if="changed" tone="needsYou" class="mx-6 mb-2" data-testid="erDiagram.changed">
      {{ t('erDiagram.changed.message') }}
      <template #action>
        <CommonButton variant="outline" data-testid="erDiagram.changed.reload" @click="session.load()">
          {{ t('erDiagram.changed.reload') }}
        </CommonButton>
      </template>
    </CommonNotice>

    <div
      v-if="busy"
      class="flex flex-1 flex-col items-center justify-center gap-3"
      data-testid="erDiagram.progress"
    >
      <CommonSpinner class="size-5" />
      <p class="text-text-2">{{ progress }}</p>
      <CommonButton
        size="sm"
        variant="outline"
        data-testid="erDiagram.progress.cancel"
        @click="session.cancel()"
      >
        {{ t('erDiagram.progress.cancel') }}
      </CommonButton>
    </div>

    <div
      v-else-if="status === 'empty'"
      class="flex flex-1 flex-col items-center justify-center gap-3"
      data-testid="erDiagram.empty"
    >
      <p class="text-title">{{ t('erDiagram.empty.title') }}</p>
      <CommonButton v-if="canCreate" size="sm" data-testid="erDiagram.empty.create" @click="createTable">
        {{ t('erDiagram.empty.create') }}
      </CommonButton>
    </div>

    <TablePicker v-else-if="status === 'tooMany'" :session="session" />

    <div
      v-else-if="status === 'cancelled'"
      class="flex flex-1 flex-col items-center justify-center gap-3"
      data-testid="erDiagram.cancelled"
    >
      <p class="text-title">{{ t('erDiagram.cancelled.title') }}</p>
      <CommonButton size="sm" data-testid="erDiagram.cancelled.retry" @click="session.load()">
        {{ t('erDiagram.cancelled.retry') }}
      </CommonButton>
    </div>

    <div
      v-else-if="status === 'failed' && error"
      class="flex flex-col gap-3 p-4"
      data-testid="erDiagram.error"
    >
      <ErrorBlock :error="error" :title="t('erDiagram.error.title')" />
      <div>
        <CommonButton size="sm" data-testid="erDiagram.error.retry" @click="session.load()">
          {{ t('erDiagram.error.retry') }}
        </CommonButton>
      </div>
    </div>

    <CommonResizablePanelGroup v-else-if="status === 'ready'" direction="horizontal" class="min-h-0 flex-1">
      <CommonResizablePanel :default-size="18" :min-size="10" class="border-r">
        <TableList :session="session" />
      </CommonResizablePanel>
      <CommonResizableHandle />
      <CommonResizablePanel :default-size="60" :min-size="30" class="p-3">
        <CommonCard
          class="h-full gap-0 overflow-hidden bg-[radial-gradient(var(--input)_1px,transparent_1px)] [background-size:16px_16px] py-0"
        >
          <DiagramCanvas :session="session">
            <template #controls>
              <DiagramControls :session="session" class="max-w-full flex-wrap justify-end" />
            </template>
          </DiagramCanvas>
        </CommonCard>
      </CommonResizablePanel>
      <CommonResizableHandle />
      <CommonResizablePanel :default-size="22" :min-size="12" class="border-l">
        <TableDetails :session="session" />
      </CommonResizablePanel>
    </CommonResizablePanelGroup>
    <!-- Before there's a diagram, the controls say why they're disabled from the tab's corner. -->
    <DiagramControls v-if="status !== 'ready'" :session="session" class="absolute right-4 bottom-4 z-10" />
    <p class="sr-only" role="status" aria-live="polite">{{ announced }}</p>
  </div>
</template>

<script setup lang="ts">
import {
  CommonDropdownMenuCheckboxItem,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonIconTile,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonPageHeader,
  CommonStatusLine,
} from '@suite/ui-kit';
import { ArrowLeft, ChevronRight, Layers } from '@lucide/vue';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { shown } from '../composables/labels';
import type { DiagramSession } from '../composables/session';

// The diagram's page header (WP 5.8 plan §2.6; UI-15, board NebER): where the diagram is (the whole schema, or one
// table's related tables with the way back), "ER diagram", how many tables it draws in words (and, in amber, when it
// isn't all of them), the depth in related mode, and a ··· menu with Keys only, Export and Copy. No primary action:
// the canvas is the work. The zoom, Fit and Re-layout sit on the canvas (DiagramControls).
const props = defineProps<{ session: DiagramSession }>();
const { t } = useI18n();
const shell = useShell();
const id = useId();

const payload = computed(() => props.session.payload.value);
const ready = computed(() => props.session.status.value === 'ready');
const notice = computed(() => {
  const n = props.session.notice.value;
  const shownTables = props.session.model.value?.tables.filter((table) => !table.stub).length ?? 0;
  if (n === 'truncated')
    return t('erDiagram.notice.truncated', { shown: shownTables, total: props.session.count.value });
  if (n === 'limited') return t('erDiagram.notice.limited', { n: shownTables });
  if (n === 'noKeys') return t('erDiagram.notice.noKeys');
  return null;
});
/** "6 of 27 tables, around orders. Drag to move, scroll to zoom." */
const status = computed(() => {
  if (!ready.value) return t('erDiagram.header.loading');
  const shownTables = props.session.model.value?.tables.filter((table) => !table.stub).length ?? 0;
  const around =
    payload.value.mode === 'related' && payload.value.start !== null
      ? t('erDiagram.header.around', { n: shownTables, name: shown(payload.value.start) }, shownTables)
      : t('erDiagram.header.tables', { n: shownTables }, shownTables);
  return [around, notice.value, t('erDiagram.header.hint')].filter(Boolean).join('. ');
});

const run = (command: string, args?: unknown) => void shell.commands.execute(command, args);
const EXPORTS = [
  { id: 'svgView', command: 'erDiagram.exportSvg', whole: false },
  { id: 'svgWhole', command: 'erDiagram.exportSvg', whole: true },
  { id: 'pngView', command: 'erDiagram.exportPng', whole: false },
  { id: 'pngWhole', command: 'erDiagram.exportPng', whole: true },
] as const;
const depth = computed({
  get: () => String(payload.value.depth),
  set: (value: string) => {
    const n = Number(value);
    if (n === 1 || n === 2 || n === 3) void props.session.setDepth(n);
  },
});
</script>

<template>
  <CommonPageHeader
    :menu-label="t('erDiagram.header.menu')"
    class="px-6 pt-5 pb-3"
    role="toolbar"
    :aria-label="t('erDiagram.toolbar.label')"
    data-testid="erDiagram.toolbar"
  >
    <template #lead>
      <CommonIconTile :size="44" applet="database"><Layers aria-hidden="true" /></CommonIconTile>
    </template>
    <template #breadcrumb>
      <nav class="flex min-w-0 items-center gap-1" data-testid="erDiagram.toolbar.breadcrumb">
        <template v-if="payload.mode === 'related' && payload.start !== null">
          <button
            type="button"
            class="hover:text-text focus-visible:ring-ring/50 inline-flex items-center gap-1 rounded-sm outline-none focus-visible:ring-3"
            :aria-label="t('erDiagram.toolbar.back')"
            data-testid="erDiagram.toolbar.back"
            @click="session.showSchema()"
          >
            <ArrowLeft class="size-3.5" aria-hidden="true" />{{ t('erDiagram.toolbar.schema') }}
          </button>
          <ChevronRight class="text-text-3 size-3.5" aria-hidden="true" />
          <span class="truncate">{{ t('erDiagram.toolbar.related', { name: shown(payload.start) }) }}</span>
        </template>
        <span v-else class="truncate">{{ t('erDiagram.toolbar.schema') }}</span>
      </nav>
    </template>
    <template #title>{{ t('erDiagram.header.title') }}</template>
    <template #status>
      <CommonStatusLine :tone="notice ? 'warning' : 'neutral'" data-testid="erDiagram.notice">{{
        status
      }}</CommonStatusLine>
    </template>
    <template v-if="payload.mode === 'related'" #actions>
      <div class="flex items-center gap-1.5">
        <CommonLabel :for="`${id}-depth`" class="text-text-2 text-sm font-normal">{{
          t('erDiagram.toolbar.depth')
        }}</CommonLabel>
        <CommonNativeSelect
          :id="`${id}-depth`"
          v-model="depth"
          class="w-36"
          data-testid="erDiagram.toolbar.depth"
        >
          <CommonNativeSelectOption v-for="n in [1, 2, 3]" :key="n" :value="String(n)">
            {{ t('erDiagram.toolbar.depthOption', { n }, n) }}
          </CommonNativeSelectOption>
        </CommonNativeSelect>
      </div>
    </template>
    <template #menu>
      <CommonDropdownMenuCheckboxItem
        :model-value="payload.compact"
        data-testid="erDiagram.toolbar.compact"
        @update:model-value="(v: boolean) => session.setCompact(v)"
      >
        {{ t('erDiagram.toolbar.compact') }}
      </CommonDropdownMenuCheckboxItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem
        v-for="item in EXPORTS"
        :key="item.id"
        :disabled="!ready"
        :data-testid="`erDiagram.export.${item.id}`"
        @select="run(item.command, { whole: item.whole })"
      >
        {{ t(`erDiagram.export.${item.id}`) }}
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        :disabled="!ready"
        data-testid="erDiagram.export.mermaid"
        @select="run('erDiagram.exportMermaid')"
      >
        {{ t('erDiagram.export.mermaid') }}
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem
        :disabled="!ready"
        data-testid="erDiagram.copy.image"
        @select="run('erDiagram.copyImage')"
      >
        {{ t('erDiagram.copy.image') }}
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        :disabled="!ready"
        data-testid="erDiagram.copy.mermaid"
        @select="run('erDiagram.copyMermaid')"
      >
        {{ t('erDiagram.copy.mermaid') }}
      </CommonDropdownMenuItem>
    </template>
  </CommonPageHeader>
</template>

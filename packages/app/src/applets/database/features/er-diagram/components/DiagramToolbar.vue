<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSwitch,
} from '@suite/ui-kit';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  FileDown,
  Fullscreen,
  LayoutGrid,
  ZoomIn,
  ZoomOut,
} from '@lucide/vue';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { useShell } from '#app/shell/use-shell';
import { shown } from '../composables/labels';
import type { DiagramSession } from '../composables/session';

// The diagram's toolbar (WP 5.8 plan §2.6): where the diagram is (the whole schema, or one table's related tables with
// the way back), the depth in related mode, keys only, the zoom and Fit, and Re-layout. No primary action: the canvas
// is the work. A pill says when the diagram isn't all of it.
const props = defineProps<{ session: DiagramSession }>();
const { t } = useI18n();
const shell = useShell();
const id = useId();

const payload = computed(() => props.session.payload.value);
// UI clarity: why the zoom, export, copy and re-layout buttons are disabled, or null when they aren't.
const blocked = computed(() => {
  switch (props.session.status.value) {
    case 'ready':
      return null;
    case 'empty':
      return t('erDiagram.toolbar.blocked.empty');
    case 'tooMany':
      return t('erDiagram.toolbar.blocked.tooMany');
    case 'cancelled':
    case 'failed':
      return t('erDiagram.toolbar.blocked.notLoaded');
    default:
      return t('erDiagram.toolbar.blocked.loading');
  }
});
const ready = computed(() => blocked.value === null);
const zoom = computed(() => Math.round(props.session.zoom.value * 100));
const notice = computed(() => {
  const n = props.session.notice.value;
  const shownTables = props.session.model.value?.tables.filter((table) => !table.stub).length ?? 0;
  if (n === 'truncated')
    return t('erDiagram.notice.truncated', { shown: shownTables, total: props.session.count.value });
  if (n === 'limited') return t('erDiagram.notice.limited', { n: shownTables });
  if (n === 'noKeys') return t('erDiagram.notice.noKeys');
  return null;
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
  <div
    role="toolbar"
    :aria-label="t('erDiagram.toolbar.label')"
    class="flex flex-wrap items-center gap-2 border-b px-3 py-1.5"
    data-testid="erDiagram.toolbar"
  >
    <nav class="flex min-w-0 items-center gap-1 text-[12.5px]" data-testid="erDiagram.toolbar.breadcrumb">
      <template v-if="payload.mode === 'related' && payload.start !== null">
        <CommonButton
          variant="ghost"
          size="sm"
          :aria-label="t('erDiagram.toolbar.back')"
          data-testid="erDiagram.toolbar.back"
          @click="session.showSchema()"
        >
          <ArrowLeft class="size-3.5" />{{ t('erDiagram.toolbar.schema') }}
        </CommonButton>
        <ChevronRight class="text-text-3 size-3.5" aria-hidden="true" />
        <span class="truncate">{{ t('erDiagram.toolbar.related', { name: shown(payload.start) }) }}</span>
      </template>
      <span v-else class="truncate">{{ t('erDiagram.toolbar.schema') }}</span>
    </nav>
    <div v-if="payload.mode === 'related'" class="flex items-center gap-1">
      <CommonLabel :for="`${id}-depth`" class="text-text-2 text-xs">{{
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
    <StatusPill v-if="notice" tone="warning" :label="notice" data-testid="erDiagram.notice" />
    <div class="ml-auto flex items-center gap-2">
      <div class="flex items-center gap-1.5">
        <CommonSwitch
          :id="`${id}-compact`"
          :model-value="payload.compact"
          data-testid="erDiagram.toolbar.compact"
          @update:model-value="(v: boolean) => session.setCompact(v)"
        />
        <CommonLabel :for="`${id}-compact`" class="text-xs">{{ t('erDiagram.toolbar.compact') }}</CommonLabel>
      </div>
      <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
      <div class="flex items-center">
        <span
          class="inline-flex"
          :title="blocked ?? undefined"
          :tabindex="blocked ? 0 : undefined"
          data-testid="erDiagram.toolbar.zoomOut.reason"
        >
          <CommonButton
            variant="ghost"
            size="icon-sm"
            :aria-label="t('erDiagram.toolbar.zoomOut')"
            :title="t('erDiagram.toolbar.zoomOut')"
            :disabled="!ready"
            data-testid="erDiagram.toolbar.zoomOut"
            @click="run('erDiagram.zoomOut')"
          >
            <ZoomOut class="size-3.5" />
          </CommonButton>
        </span>
        <span
          class="w-12 text-center font-mono text-xs tabular-nums"
          data-testid="erDiagram.toolbar.zoomLevel"
        >
          {{ t('erDiagram.toolbar.zoomLevel', { n: zoom }) }}
        </span>
        <span
          class="inline-flex"
          :title="blocked ?? undefined"
          :tabindex="blocked ? 0 : undefined"
          data-testid="erDiagram.toolbar.zoomIn.reason"
        >
          <CommonButton
            variant="ghost"
            size="icon-sm"
            :aria-label="t('erDiagram.toolbar.zoomIn')"
            :title="t('erDiagram.toolbar.zoomIn')"
            :disabled="!ready"
            data-testid="erDiagram.toolbar.zoomIn"
            @click="run('erDiagram.zoomIn')"
          >
            <ZoomIn class="size-3.5" />
          </CommonButton>
        </span>
        <span
          class="inline-flex"
          :title="blocked ?? undefined"
          :tabindex="blocked ? 0 : undefined"
          data-testid="erDiagram.toolbar.fit.reason"
        >
          <CommonButton
            variant="ghost"
            size="icon-sm"
            :aria-label="t('erDiagram.toolbar.fit')"
            :title="t('erDiagram.toolbar.fit')"
            :disabled="!ready"
            data-testid="erDiagram.toolbar.fit"
            @click="run('erDiagram.fit')"
          >
            <Fullscreen class="size-3.5" />
          </CommonButton>
        </span>
      </div>
      <CommonDropdownMenu>
        <span
          class="inline-flex"
          :title="blocked ?? undefined"
          :tabindex="blocked ? 0 : undefined"
          data-testid="erDiagram.toolbar.export.reason"
        >
          <CommonDropdownMenuTrigger as-child>
            <CommonButton variant="outline" size="sm" :disabled="!ready" data-testid="erDiagram.toolbar.export">
              <FileDown class="size-3.5" />{{ t('erDiagram.toolbar.export') }}<ChevronDown class="size-3" />
            </CommonButton>
          </CommonDropdownMenuTrigger>
        </span>
        <CommonDropdownMenuContent align="end">
          <CommonDropdownMenuItem
            v-for="item in EXPORTS"
            :key="item.id"
            :data-testid="`erDiagram.export.${item.id}`"
            @select="run(item.command, { whole: item.whole })"
          >
            {{ t(`erDiagram.export.${item.id}`) }}
          </CommonDropdownMenuItem>
          <CommonDropdownMenuSeparator />
          <CommonDropdownMenuItem
            data-testid="erDiagram.export.mermaid"
            @select="run('erDiagram.exportMermaid')"
          >
            {{ t('erDiagram.export.mermaid') }}
          </CommonDropdownMenuItem>
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
      <CommonDropdownMenu>
        <span
          class="inline-flex"
          :title="blocked ?? undefined"
          :tabindex="blocked ? 0 : undefined"
          data-testid="erDiagram.toolbar.copy.reason"
        >
          <CommonDropdownMenuTrigger as-child>
            <CommonButton variant="outline" size="sm" :disabled="!ready" data-testid="erDiagram.toolbar.copy">
              <ClipboardCopy class="size-3.5" />{{ t('erDiagram.toolbar.copy') }}<ChevronDown class="size-3" />
            </CommonButton>
          </CommonDropdownMenuTrigger>
        </span>
        <CommonDropdownMenuContent align="end">
          <CommonDropdownMenuItem data-testid="erDiagram.copy.image" @select="run('erDiagram.copyImage')">
            {{ t('erDiagram.copy.image') }}
          </CommonDropdownMenuItem>
          <CommonDropdownMenuItem data-testid="erDiagram.copy.mermaid" @select="run('erDiagram.copyMermaid')">
            {{ t('erDiagram.copy.mermaid') }}
          </CommonDropdownMenuItem>
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
      <span
        class="inline-flex"
        :title="blocked ?? undefined"
        :tabindex="blocked ? 0 : undefined"
        data-testid="erDiagram.toolbar.relayout.reason"
      >
        <CommonButton
          variant="outline"
          size="sm"
          :disabled="!ready"
          data-testid="erDiagram.toolbar.relayout"
          @click="session.relayout()"
        >
          <LayoutGrid class="size-3.5" />{{ t('erDiagram.toolbar.relayout') }}
        </CommonButton>
      </span>
    </div>
  </div>
</template>

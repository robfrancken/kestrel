<script setup lang="ts">
import { ChevronDown, Copy, Download, Gauge, Sparkles } from '@lucide/vue';
import { EXPLAIN_EXPORT_FORMATS, type ExplainExportFormat, type ExplainPlan } from '@suite/contracts';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell, useShellInternal } from '#app/shell/use-shell';
import { formatMs, nodeCount, type PlanLayout, type PlanView, type WidthBy } from '../model';

// The plan's toolbar (WP 5.9 plan §2.5): its summary, the view (the diagram, the engine's raw text, or statistics by
// step type or by table), the diagram's layout and what its widths measure (both settings), Run with ANALYZE where the
// driver has it, Copy, and Export as JSON or the flame graph as SVG or PNG. No primary action. Why is this slow? (WP
// 5.17) runs the AI assistant's command on the tab, and shows only while that command is enabled, so never while AI is
// off.

const props = defineProps<{
  plan: ExplainPlan;
  view: PlanView;
  layout: PlanLayout;
  widthBy: WidthBy;
  canAnalyze: boolean;
  running: boolean;
}>();
const emit = defineEmits<{
  view: [value: PlanView];
  layout: [value: PlanLayout];
  widthBy: [value: WidthBy];
  analyze: [];
  copy: [what: 'json' | 'raw'];
  export: [format: ExplainExportFormat];
}>();
const { t } = useI18n();
const shell = useShell();
const commands = useShellInternal().commands;
const canAskAi = computed(() => commands.enabled('ai.explainPlan'));
const whySlow = (): void => void shell.commands.execute('ai.explainPlan').catch(() => undefined);

const steps = computed(() => nodeCount(props.plan.root));
// UI clarity: why Run and time it is disabled, or null when it isn't.
const analyzeBlocked = computed(() => (props.running ? t('query.plan.toolbar.analyzeBlocked') : null));
const VIEWS: PlanView[] = ['diagram', 'raw', 'byType', 'byTable'];
const LAYOUTS: PlanLayout[] = ['tree', 'flame'];
const MEASURES: WidthBy[] = ['time', 'cost'];

/** A single-choice toggle group can be cleared by clicking its value again: that keeps the value. */
function pick<T extends string>(values: readonly T[], value: unknown, apply: (value: T) => void): void {
  if (typeof value === 'string' && (values as readonly string[]).includes(value)) apply(value as T);
}
</script>

<template>
  <div
    class="border-line flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1 text-xs"
    role="toolbar"
    :aria-label="t('query.plan.toolbar.label')"
    data-testid="query.plan.toolbar"
  >
    <p class="text-text-2 flex items-center gap-1.5 tabular-nums" data-testid="query.plan.summary">
      <span class="text-text font-medium">{{
        t(plan.analyzed ? 'query.plan.summary.analyzed' : 'query.plan.summary.planned')
      }}</span>
      <template v-if="plan.planningMs !== null">
        <span class="text-text-3" aria-hidden="true">{{ t('query.results.separator') }}</span>
        <span>{{ t('query.plan.summary.planning', { ms: formatMs(plan.planningMs) }) }}</span>
      </template>
      <template v-if="plan.executionMs !== null">
        <span class="text-text-3" aria-hidden="true">{{ t('query.results.separator') }}</span>
        <span>{{ t('query.plan.summary.execution', { ms: formatMs(plan.executionMs) }) }}</span>
      </template>
      <span class="text-text-3" aria-hidden="true">{{ t('query.results.separator') }}</span>
      <span>{{ t('query.plan.summary.steps', { n: steps }, steps) }}</span>
    </p>

    <div class="ml-auto flex flex-wrap items-center gap-2">
      <CommonToggleGroup
        type="single"
        variant="outline"
        size="sm"
        :spacing="0"
        :model-value="view"
        :aria-label="t('query.plan.view.label')"
        data-testid="query.plan.view"
        @update:model-value="(value) => pick(VIEWS, value, (v) => emit('view', v))"
      >
        <CommonToggleGroupItem
          v-for="value in VIEWS"
          :key="value"
          :value="value"
          class="px-2 text-xs"
          :data-testid="`query.plan.view.${value}`"
          >{{ t(`query.plan.view.${value}`) }}</CommonToggleGroupItem
        >
      </CommonToggleGroup>
      <CommonToggleGroup
        v-if="view === 'diagram'"
        type="single"
        variant="outline"
        size="sm"
        :spacing="0"
        :model-value="layout"
        :aria-label="t('query.plan.toolbar.layout')"
        data-testid="query.plan.toolbar.layout"
        @update:model-value="(value) => pick(LAYOUTS, value, (v) => emit('layout', v))"
      >
        <CommonToggleGroupItem
          v-for="value in LAYOUTS"
          :key="value"
          :value="value"
          class="px-2 text-xs"
          :data-testid="`query.plan.toolbar.layout.${value}`"
          >{{ t(`query.plan.layout.${value}`) }}</CommonToggleGroupItem
        >
      </CommonToggleGroup>
      <CommonToggleGroup
        v-if="view === 'diagram'"
        type="single"
        variant="outline"
        size="sm"
        :spacing="0"
        :model-value="widthBy"
        :aria-label="t('query.plan.toolbar.widthBy')"
        data-testid="query.plan.toolbar.widthBy"
        @update:model-value="(value) => pick(MEASURES, value, (v) => emit('widthBy', v))"
      >
        <CommonToggleGroupItem
          v-for="value in MEASURES"
          :key="value"
          :value="value"
          class="px-2 text-xs"
          :data-testid="`query.plan.toolbar.widthBy.${value}`"
          >{{ t(`query.plan.widthBy.${value}`) }}</CommonToggleGroupItem
        >
      </CommonToggleGroup>
      <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
      <span
        v-if="canAnalyze"
        class="inline-flex"
        :title="analyzeBlocked ?? undefined"
        :tabindex="analyzeBlocked ? 0 : undefined"
        data-testid="query.plan.toolbar.analyze.reason"
      >
        <CommonButton
          variant="outline"
          size="sm"
          class="h-[30px]"
          :disabled="analyzeBlocked !== null"
          :title="t('query.plan.toolbar.analyzeHelp')"
          data-testid="query.plan.toolbar.analyze"
          @click="emit('analyze')"
        >
          <Gauge class="size-4" aria-hidden="true" />
          {{ t('query.plan.toolbar.analyze') }}
        </CommonButton>
      </span>
      <CommonButton
        v-if="canAskAi"
        variant="outline"
        size="sm"
        class="h-[30px]"
        data-testid="query.plan.toolbar.whySlow"
        @click="whySlow"
      >
        <Sparkles class="size-4" aria-hidden="true" />
        {{ t('query.plan.toolbar.whySlow') }}
      </CommonButton>
      <CommonDropdownMenu>
        <CommonDropdownMenuTrigger as-child>
          <CommonButton variant="outline" size="sm" class="h-[30px]" data-testid="query.plan.toolbar.copy">
            <Copy class="size-4" aria-hidden="true" />
            {{ t('query.plan.toolbar.copy') }}
            <ChevronDown class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="end" data-testid="query.plan.copy">
          <CommonDropdownMenuItem data-testid="query.plan.copy.json" @select="emit('copy', 'json')">{{
            t('query.plan.copy.json')
          }}</CommonDropdownMenuItem>
          <CommonDropdownMenuItem data-testid="query.plan.copy.raw" @select="emit('copy', 'raw')">{{
            t('query.plan.copy.raw')
          }}</CommonDropdownMenuItem>
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
      <CommonDropdownMenu>
        <CommonDropdownMenuTrigger as-child>
          <CommonButton variant="outline" size="sm" class="h-[30px]" data-testid="query.plan.toolbar.export">
            <Download class="size-4" aria-hidden="true" />
            {{ t('query.plan.toolbar.export') }}
            <ChevronDown class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="end" data-testid="query.plan.export">
          <CommonDropdownMenuItem
            v-for="format in EXPLAIN_EXPORT_FORMATS"
            :key="format"
            :data-testid="`query.plan.export.${format}`"
            @select="emit('export', format)"
            >{{ t(`query.plan.export.${format}`) }}</CommonDropdownMenuItem
          >
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
    </div>
  </div>
</template>

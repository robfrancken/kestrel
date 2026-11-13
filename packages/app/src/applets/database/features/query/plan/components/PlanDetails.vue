<script setup lang="ts">
import { PanelRightClose } from '@lucide/vue';
import type { ExplainHighlight, ExplainNode, ObjectRef } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatCount } from '#app/applets/database/features/query/composables/display';
import { formatCost, formatMs, selfTimeMs } from '../model';
import HighlightPill from './HighlightPill.vue';

// The selected step's details (WP 5.9 plan §2.5): its highlights with what they mean, then every number the engine
// gave for it and its engine-specific properties, as they came. Plan text is the database's: shown as text, never HTML.

const props = defineProps<{
  node: ExplainNode | null;
  highlights: ExplainHighlight[];
  canOpenTable: boolean;
}>();
const emit = defineEmits<{ collapse: []; openTable: [ref: ObjectRef] }>();
const { t } = useI18n();

const relationName = (ref: ObjectRef): string =>
  [ref.database, ref.schema, ref.name].filter((part) => part !== null).join('.');

/** The node's fields that have a value, as label and text. */
const fields = computed(() => {
  const node = props.node;
  if (!node) return [];
  const yesNo = (value: boolean): string => t(value ? 'query.plan.details.yes' : 'query.plan.details.no');
  const self = selfTimeMs(node);
  const entries: [string, string | null][] = [
    ['relation', node.relation ? relationName(node.relation) : null],
    ['detail', node.detail],
    ['estimatedRows', node.estimatedRows === null ? null : formatCount(node.estimatedRows)],
    ['actualRows', node.actualRows === null ? null : formatCount(node.actualRows)],
    ['loops', node.loops === null ? null : formatCount(node.loops)],
    ['startupCost', node.startupCost === null ? null : formatCost(node.startupCost)],
    ['totalCost', node.totalCost === null ? null : formatCost(node.totalCost)],
    ['time', node.actualTimeMs === null ? null : formatMs(node.actualTimeMs)],
    ['selfTime', self === null ? null : formatMs(self)],
    [
      'buffers',
      node.buffers
        ? t('query.plan.details.buffersValue', {
            hit: formatCount(node.buffers.hit),
            read: formatCount(node.buffers.read),
            written: formatCount(node.buffers.written),
          })
        : null,
    ],
    ['spilled', node.spilled === null ? null : yesNo(node.spilled)],
    ['fullScan', node.fullScan === null ? null : yesNo(node.fullScan)],
  ];
  return entries.flatMap(([key, value]) => (value === null ? [] : [{ key, value }]));
});

const extra = computed(() => Object.entries(props.node?.extra ?? {}).filter(([, value]) => value !== null));

function description(highlight: ExplainHighlight): string {
  const node = props.node;
  if (highlight.kind !== 'estimateMiss' || !node)
    return t(`query.plan.highlight.description.${highlight.kind}`);
  return t('query.plan.highlight.description.estimateMiss', {
    estimated: node.estimatedRows === null ? '—' : formatCount(node.estimatedRows),
    actual: node.actualRows === null ? '—' : formatCount(node.actualRows),
  });
}
</script>

<template>
  <aside
    class="border-line flex w-72 shrink-0 flex-col overflow-hidden border-l"
    :aria-label="t('query.plan.details.label')"
    data-testid="query.plan.details"
  >
    <div class="border-line flex h-8 shrink-0 items-center gap-2 border-b pr-1 pl-3">
      <h3
        class="text-text min-w-0 flex-1 truncate text-xs font-semibold"
        :translate="node ? 'no' : undefined"
      >
        {{ node?.type ?? t('query.plan.details.label') }}
      </h3>
      <CommonButton
        variant="ghost"
        size="icon-xs"
        :aria-label="t('query.plan.details.collapse')"
        :title="t('query.plan.details.collapse')"
        data-testid="query.plan.details.collapse"
        @click="emit('collapse')"
      >
        <PanelRightClose class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </div>
    <!-- It scrolls, so the keyboard can reach it (axe scrollable-region-focusable), as the raw plan's does. -->
    <div
      tabindex="0"
      class="focus-visible:ring-ring min-h-0 flex-1 overflow-auto p-3 text-xs outline-none focus-visible:ring-1 focus-visible:ring-inset"
      data-testid="query.plan.details.body"
    >
      <p v-if="!node" class="text-text-3">{{ t('query.plan.details.empty') }}</p>
      <template v-else>
        <section v-if="highlights.length > 0" class="mb-3 grid gap-2">
          <h4 class="text-text-3 font-medium">{{ t('query.plan.details.problems') }}</h4>
          <div v-for="highlight in highlights" :key="highlight.kind" class="grid gap-1">
            <HighlightPill
              class="justify-self-start"
              :highlight="highlight"
              :testid="`query.plan.details.highlight.${highlight.kind}`"
            />
            <p class="text-text-2">{{ description(highlight) }}</p>
          </div>
        </section>
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          <template v-for="field in fields" :key="field.key">
            <dt class="text-text-3">{{ t(`query.plan.details.${field.key}`) }}</dt>
            <dd
              class="text-text break-words"
              translate="no"
              :class="field.key === 'detail' || field.key === 'relation' ? '' : 'font-mono tabular-nums'"
            >
              {{ field.value }}
            </dd>
          </template>
        </dl>
        <CommonButton
          v-if="canOpenTable && node.relation"
          variant="outline"
          size="xs"
          class="mt-3"
          data-testid="query.plan.details.openTable"
          @click="node.relation && emit('openTable', node.relation)"
        >
          {{ t('query.plan.details.openTable') }}
        </CommonButton>
        <section v-if="extra.length > 0" class="mt-3 grid gap-1">
          <h4 class="text-text-3 font-medium">{{ t('query.plan.details.extra') }}</h4>
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            <template v-for="[key, value] in extra" :key="key">
              <dt class="text-text-3 break-words" translate="no">{{ key }}</dt>
              <dd class="text-text font-mono break-words" translate="no">{{ String(value) }}</dd>
            </template>
          </dl>
        </section>
      </template>
    </div>
  </aside>
</template>

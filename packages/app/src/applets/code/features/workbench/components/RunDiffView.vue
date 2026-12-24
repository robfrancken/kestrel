<script setup lang="ts">
import type { CodeRunRecord, CodeRunSummary, CodeWrite } from '@suite/contracts';
import { X } from '@lucide/vue';
import {
  CommonButton,
  CommonCard,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { attempt } from '../composables/context';
import { formatMs } from '../composables/format';
import { runTimeLabel } from '../composables/history';
import { summaryText, useSlowMs } from '../composables/lens';
import { diffQueries, diffValues, diffWrites } from '../diff';
import { useHistoryStore } from '../stores/history';
import { foldEvents } from '../stores/runs';
import LineDiff from './LineDiff.vue';
import { PANE_CARD } from './pane-card';
import TreeDiffNode from './TreeDiffNode.vue';

// Comparing two stored runs of a scratchpad (query-lens design §6.2): the run picked against the one before it, either
// side changeable. Result and dumps as a tree diff, queries per shape with both summary lines, writes per connection,
// table and operation, and output and code as line diffs. A side that kept no values is compared on queries, writes
// and code only, and a side whose snapshot was cut is marked.
const props = defineProps<{ runs: readonly CodeRunSummary[]; initialAfter: string }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const history = useHistoryStore();
const slowMs = useSlowMs();

/** The run before `runId` in the list (which is newest first), else the newest other one. */
function previous(runId: string): string {
  const index = props.runs.findIndex((run) => run.runId === runId);
  return (props.runs[index + 1] ?? props.runs.find((run) => run.runId !== runId))?.runId ?? runId;
}

const afterId = shallowRef(props.initialAfter);
const beforeId = shallowRef(previous(props.initialAfter));
const before = shallowRef<CodeRunRecord | null>(null);
const after = shallowRef<CodeRunRecord | null>(null);

watch(
  [beforeId, afterId],
  async ([b, a]) => {
    const [left, right] = await Promise.all([
      attempt('code.history.error.load', () => history.get(b)),
      attempt('code.history.error.load', () => history.get(a)),
    ]);
    if (b !== beforeId.value || a !== afterId.value) return;
    before.value = left ?? null;
    after.value = right ?? null;
  },
  { immediate: true },
);

const ready = computed(() => (before.value && after.value ? { b: before.value, a: after.value } : null));
const valuesKept = computed(
  () => ready.value !== null && ready.value.b.valuesKept && ready.value.a.valuesKept,
);
/** Both sides' output as the output tabs fold it: result, dumps and echoed text. */
const outputs = computed(() =>
  ready.value ? { b: foldEvents(ready.value.b.events), a: foldEvents(ready.value.a.events) } : null,
);
const text = (chunks: readonly { text: string }[]): string => chunks.map((chunk) => chunk.text).join('');

const result = computed(() =>
  outputs.value && valuesKept.value ? diffValues(outputs.value.b.result, outputs.value.a.result) : null,
);
const dumps = computed(() => {
  if (!outputs.value || !valuesKept.value) return [];
  const { b, a } = { b: outputs.value.b.dumps, a: outputs.value.a.dumps };
  return Array.from({ length: Math.max(b.length, a.length) }, (_, i) =>
    diffValues(b[i] ?? null, a[i] ?? null),
  );
});
const queries = computed(() =>
  ready.value ? diffQueries(ready.value.b.events, ready.value.a.events, slowMs.value) : null,
);
const changedShapes = computed(
  () =>
    queries.value?.shapes.filter(
      (shape) => shape.before.count !== shape.after.count || shape.before.totalMs !== shape.after.totalMs,
    ) ?? [],
);
const writes = computed(() => (ready.value ? diffWrites(ready.value.b.writes, ready.value.a.writes) : []));

const option = (run: CodeRunSummary): string =>
  `${runTimeLabel(run.startedAt)} · ${t(`code.outcome.${run.outcome}`)}`;
const writeText = (write: CodeWrite | null): string =>
  write === null
    ? t('code.diff.none')
    : write.rows === null
      ? t('code.writes.statements', { n: write.statements }, write.statements)
      : t('code.writes.rows', { n: write.rows }, write.rows);
const writeLabel = (write: CodeWrite): string =>
  t('code.diff.writeKey', {
    operation: write.operation,
    table: write.table ?? t('code.writes.unknownTable'),
    connection: write.connection,
  });

const SECTION = 'grid gap-1.5';
const HEADING = 'text-text-2 text-xs font-medium';
</script>

<template>
  <CommonCard class="h-full min-h-0 gap-0 overflow-hidden py-0" :class="PANE_CARD" data-testid="code.diff">
    <!-- The title and Close on one line, the two runs under them: side by side, they'd wrap one under the title. -->
    <div class="border-line bg-surface-1 grid shrink-0 gap-2 border-b px-3 py-2 text-xs">
      <div class="flex items-center gap-2">
        <h2 class="text-text flex-1 text-sm font-medium">{{ t('code.diff.title') }}</h2>
        <CommonButton
          variant="ghost"
          size="icon-xs"
          class="text-text-2"
          :aria-label="t('code.diff.close')"
          :title="t('code.diff.close')"
          data-testid="code.diff.close"
          @click="emit('close')"
        >
          <X class="size-3.5" aria-hidden="true" />
        </CommonButton>
      </div>
      <div class="flex flex-wrap items-end gap-3">
        <div class="grid gap-0.5">
          <CommonLabel for="code-diff-before" class="text-xs">{{ t('code.diff.before') }}</CommonLabel>
          <CommonNativeSelect
            id="code-diff-before"
            :model-value="beforeId"
            data-testid="code.diff.before"
            @change="beforeId = ($event.target as HTMLSelectElement).value"
          >
            <CommonNativeSelectOption v-for="run in runs" :key="run.runId" :value="run.runId">{{
              option(run)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <div class="grid gap-0.5">
          <CommonLabel for="code-diff-after" class="text-xs">{{ t('code.diff.after') }}</CommonLabel>
          <CommonNativeSelect
            id="code-diff-after"
            :model-value="afterId"
            data-testid="code.diff.after"
            @change="afterId = ($event.target as HTMLSelectElement).value"
          >
            <CommonNativeSelectOption v-for="run in runs" :key="run.runId" :value="run.runId">{{
              option(run)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
      </div>
    </div>
    <!-- Focusable, so the keyboard can scroll a comparison taller than the pane. -->
    <div
      v-if="ready"
      class="focus-visible:ring-ring grid min-h-0 flex-1 content-start gap-4 overflow-auto rounded-sm p-3 text-xs outline-none focus-visible:ring-2"
      tabindex="0"
      role="region"
      :aria-label="t('code.diff.title')"
    >
      <div v-if="!valuesKept || ready.b.snapshotTruncated || ready.a.snapshotTruncated" class="grid gap-1">
        <p v-if="!valuesKept" class="text-text-2" role="status" data-testid="code.diff.notKept">
          {{ t('code.diff.notKept') }}
        </p>
        <p v-if="ready.b.snapshotTruncated" class="text-warning" data-testid="code.diff.cut.before">
          {{ t('code.diff.cut.before') }}
        </p>
        <p v-if="ready.a.snapshotTruncated" class="text-warning" data-testid="code.diff.cut.after">
          {{ t('code.diff.cut.after') }}
        </p>
      </div>
      <section v-if="valuesKept" :class="SECTION" data-testid="code.diff.result">
        <h3 :class="HEADING">{{ t('code.diff.result') }}</h3>
        <ul v-if="result" class="text-data grid font-mono">
          <TreeDiffNode :diff="result" label="" test-id="code.diff.result.root" />
        </ul>
        <p v-else class="text-text-3">{{ t('code.diff.none') }}</p>
        <ul v-if="dumps.length > 0" class="text-data grid font-mono">
          <template v-for="(dump, index) in dumps" :key="index">
            <TreeDiffNode
              v-if="dump"
              :diff="dump"
              :label="t('code.dumps.item', { n: index + 1 })"
              :test-id="`code.diff.dump.${index}`"
            />
          </template>
        </ul>
      </section>
      <section v-if="queries" :class="SECTION" data-testid="code.diff.queries">
        <h3 :class="HEADING">{{ t('code.diff.queries') }}</h3>
        <p class="tabular-nums" data-testid="code.diff.queries.summary">
          <span class="text-text-2">{{ summaryText(queries.lenses[0], t) }}</span>
          <span aria-hidden="true" class="px-1">{{ t('code.diff.arrow') }}</span
          ><span class="sr-only">{{ t('code.diff.becomes') }}</span>
          <span class="text-text">{{ summaryText(queries.lenses[1], t) }}</span>
        </p>
        <p
          v-for="group in queries.groupsGone"
          :key="`gone:${group.key}`"
          class="text-success"
          data-testid="code.diff.queries.gone"
        >
          {{ t('code.diff.groupGone', { table: group.table ?? t('code.lens.unknownTable') }) }}
        </p>
        <p
          v-for="group in queries.groupsAppeared"
          :key="`new:${group.key}`"
          class="text-danger"
          data-testid="code.diff.queries.appeared"
        >
          {{ t('code.diff.groupAppeared', { table: group.table ?? t('code.lens.unknownTable') }) }}
        </p>
        <ul v-if="changedShapes.length > 0" class="grid gap-0.5">
          <li
            v-for="(shape, index) in changedShapes"
            :key="shape.key"
            class="flex min-w-0 items-center gap-2 tabular-nums"
            :data-testid="`code.diff.shape.${index}`"
          >
            <code class="text-data text-text min-w-0 flex-1 truncate font-mono" :title="shape.sql">{{
              shape.sql
            }}</code>
            <span class="shrink-0">{{
              t('code.diff.shape', {
                before: shape.before.count,
                after: shape.after.count,
                beforeMs: formatMs(shape.before.totalMs),
                afterMs: formatMs(shape.after.totalMs),
              })
            }}</span>
          </li>
        </ul>
        <p v-else class="text-text-3">{{ t('code.diff.queriesSame') }}</p>
      </section>
      <section :class="SECTION" data-testid="code.diff.writes">
        <h3 :class="HEADING">{{ t('code.diff.writes') }}</h3>
        <ul v-if="writes.length > 0" class="grid gap-0.5">
          <li v-for="(write, index) in writes" :key="write.key" :data-testid="`code.diff.write.${index}`">
            {{ writeLabel((write.after ?? write.before)!) }}
            <span class="text-text-2">{{ writeText(write.before) }}</span>
            <span aria-hidden="true" class="px-1">{{ t('code.diff.arrow') }}</span
            ><span class="sr-only">{{ t('code.diff.becomes') }}</span>
            <span class="text-text">{{ writeText(write.after) }}</span>
          </li>
        </ul>
        <p v-else class="text-text-3">{{ t('code.diff.none') }}</p>
      </section>
      <section v-if="valuesKept" :class="SECTION" data-testid="code.diff.output">
        <h3 :class="HEADING">{{ t('code.diff.output') }}</h3>
        <LineDiff
          v-if="outputs"
          :before="text(outputs.b.output)"
          :after="text(outputs.a.output)"
          test-id="code.diff.output.lines"
        />
      </section>
      <section :class="SECTION" data-testid="code.diff.code">
        <h3 :class="HEADING">{{ t('code.diff.code') }}</h3>
        <LineDiff :before="ready.b.code" :after="ready.a.code" test-id="code.diff.code.lines" />
      </section>
    </div>
  </CommonCard>
</template>

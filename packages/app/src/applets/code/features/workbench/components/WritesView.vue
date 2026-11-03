<script setup lang="ts">
import { CODE_APPLY_WINDOW_MS, type CodeWrite, type ProjectEnvironment } from '@suite/contracts';
import { TriangleAlert } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useTabActions } from '../composables/tab-actions';
import { useRunsStore, type RunRecord } from '../stores/runs';
import { sameTarget } from '../stores/targets';

// The Writes tab (query-lens design §5.4, §5.5, §8): one line per connection, table and operation, worded for a Dry
// run ("would delete 1 row in users") or for a Write and an Apply ("deleted 1 row in users"). A Dry run that finished
// ok offers Apply to its environment, with the side-effect warning and the dry run's age (refreshed every 30 s); past
// the apply window it offers Dry-run again, while the tab's chip still points where the dry run ran (it runs there). An
// Apply whose writes didn't match shows the dry run's against its own.
const AGE_REFRESH_MS = 30_000;
const props = defineProps<{ record: RunRecord; environment: ProjectEnvironment | null }>();
const { t } = useI18n();
const runs = useRunsStore();
const actions = useTabActions();

const now = shallowRef(Date.now());
const timer = setInterval(() => (now.value = Date.now()), AGE_REFRESH_MS);
onBeforeUnmount(() => clearInterval(timer));

const output = computed(() => props.record.output);
const writes = computed(() => output.value.writes ?? []);
const dry = computed(() => props.record.level === 'dryRun');
const mismatch = computed(() => output.value.statuses.some((s) => s.code === 'applyMismatch'));
const applicable = computed(
  () => dry.value && props.record.finished?.outcome === 'ok' && writes.value.length > 0,
);
const age = computed(() => Math.max(0, now.value - (props.record.finishedAt ?? now.value)));
const expired = computed(() => age.value > CODE_APPLY_WINDOW_MS);
const here = computed(() => actions !== null && sameTarget(props.record.target, actions.target()));
const running = computed(() => (actions ? runs.running(actions.tabId) : true));
// Why Apply and Dry run again are off (UI clarity, pass 2): their tooltip says so.
const runningWhy = computed(() => (running.value ? t('code.why.running') : undefined));
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const ageText = computed(() => {
  const minutes = Math.floor(age.value / 60_000);
  return t('code.apply.age', { age: relative.format(-minutes, 'minute') });
});

/** Where the dry run ran: its environment's name when the tab still shows that environment. */
const place = computed(() => {
  const target = props.record.target;
  if (target.kind !== 'environment') return null;
  return props.environment?.key === target.environmentKey ? props.environment.name : target.environmentKey;
});

const state = computed(() => {
  if (dry.value) return t('code.writes.state.dryRun');
  if (props.record.level !== 'apply') return null;
  return t(output.value.applied ? 'code.writes.state.applied' : 'code.writes.state.notApplied');
});

/** "would delete 1 row in users", "deleted 3 rows in orders"; rows unknown read "rows". */
function describe(write: CodeWrite, done: boolean): string {
  const rows =
    write.rows === null ? t('code.writes.someRows') : t('code.writes.rows', { n: write.rows }, write.rows);
  return t(`code.writes.op.${write.operation}.${done ? 'done' : 'dry'}`, {
    rows,
    table: write.table ?? t('code.writes.unknownTable'),
  });
}

function apply(): void {
  if (actions) void runs.apply(actions.tabId, props.record);
}
</script>

<template>
  <div class="grid gap-2 p-3 text-xs" data-testid="code.writes">
    <p v-if="state" class="text-text-2" data-testid="code.writes.state">{{ state }}</p>
    <template v-if="mismatch">
      <p class="text-danger font-medium" data-testid="code.writes.mismatch">
        {{ t('code.writes.mismatch') }}
      </p>
      <div class="grid grid-cols-2 gap-3">
        <section class="grid gap-1" data-testid="code.writes.expected">
          <h3 class="text-text-3 font-medium">{{ t('code.writes.expected') }}</h3>
          <ul class="grid gap-0.5">
            <li v-for="(write, index) in record.expectWrites ?? []" :key="index" class="text-text">
              {{ describe(write, false) }}
            </li>
          </ul>
        </section>
        <section class="grid gap-1" data-testid="code.writes.actual">
          <h3 class="text-text-3 font-medium">{{ t('code.writes.actual') }}</h3>
          <ul class="grid gap-0.5">
            <li v-for="(write, index) in writes" :key="index" class="text-text">
              {{ describe(write, true) }}
            </li>
          </ul>
        </section>
      </div>
    </template>
    <ul v-else class="grid">
      <li
        v-for="(write, index) in writes"
        :key="index"
        class="border-line-faint flex min-w-0 items-baseline gap-3 border-b py-1 last:border-b-0"
        :data-testid="`code.writes.${index}`"
      >
        <span class="text-text min-w-0 flex-1" :data-testid="`code.writes.${index}.text`">{{
          describe(write, !dry)
        }}</span>
        <span v-if="write.rows === null" class="text-text-3 shrink-0">{{
          t('code.writes.rowsUnknown')
        }}</span>
        <span class="text-text-3 shrink-0 tabular-nums">{{
          t('code.writes.statements', { n: write.statements }, write.statements)
        }}</span>
        <span class="text-text-3 shrink-0">{{
          t('code.queries.connection', { name: write.connection })
        }}</span>
      </li>
    </ul>
    <template v-if="applicable">
      <p class="bg-warning-soft text-text flex items-start gap-2 rounded-sm px-2 py-1.5" role="note">
        <TriangleAlert class="text-warning mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span data-testid="code.apply.warning">{{ t('code.apply.warning') }}</span>
      </p>
      <div class="flex items-center gap-3">
        <CommonButton
          v-if="!expired"
          size="sm"
          :disabled="running"
          :title="runningWhy"
          data-testid="code.apply"
          @click="apply"
          >{{ place ? t('code.apply.to', { environment: place }) : t('code.apply.here') }}</CommonButton
        >
        <CommonButton
          v-else-if="here"
          variant="outline"
          size="sm"
          :disabled="running"
          :title="runningWhy"
          data-testid="code.apply.again"
          @click="actions?.dryRun()"
          >{{ t('code.apply.again') }}</CommonButton
        >
        <span class="text-text-3 ml-auto" data-testid="code.apply.age">{{ ageText }}</span>
      </div>
    </template>
  </div>
</template>

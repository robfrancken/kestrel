<script setup lang="ts">
import type { CapturedRequest, Site } from '@suite/contracts';
import { Copy, FileCode, Telescope, Zap } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonChip } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionPicker from '#app/shared/connection-pick/ConnectionPicker.vue';
import { connectionPickerState } from '#app/shared/connection-pick/picker';
import { explainState, type LensQuery } from '#app/shared/lens';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import {
  explainChoice,
  explainContext,
  explainInDatabase,
  type ExplainContext,
} from '../composables/explain';
import { editorPath, lensOf, lensSummary } from '../composables/requests';

// A captured request's queries through the shared query lens (capture and snapshot design §7): the summary line, then
// each query with its badges (duplicate, N+1, slow), time, values and origin, which opens in the editor from the
// site's root. Copy SQL always. Explain in the database applet (§8.4) shows for a statement with a plan while a saved
// connection fits it; a query whose values were cut or redacted says so and keeps it off, as the plan would be wrong.
const props = defineProps<{ request: CapturedRequest; site: Site }>();
const { t } = useI18n();
const ctx = useShell();
const settings = useSettingsStore();
const lens = computed(() => lensOf(props.request, settings.settings['code.lens.slowQueryMs']));
/** How many queries ran as part of an N+1 group: the amber line's count. */
const nPlusOne = computed(() => lens.value.queries.filter((query) => query.groupId !== null).length);
const picker = connectionPickerState();
const explaining = shallowRef<ExplainContext | null>(null);
watch(
  () => props.site.id,
  async () => {
    explaining.value = null;
    explaining.value = await explainContext(props.site).catch(() => null);
  },
  { immediate: true },
);
/** Explain for each query: hidden (null), on, or off with the reason. */
const explains = computed(() =>
  lens.value.queries.map((query) => {
    const context = explaining.value;
    return context && explainChoice(context, query.event) ? explainState(query.event) : null;
  }),
);

function explain(query: LensQuery): void {
  const context = explaining.value;
  if (context) void explainInDatabase(props.site, context, query.event, picker.pick);
}
const summary = computed(() =>
  lensSummary(lens.value)
    .map(({ key, params }) =>
      'ms' in params
        ? t(key, { ms: Math.round(Number(params['ms'])) })
        : t(key, params, typeof params['n'] === 'number' ? params['n'] : 2),
    )
    .join(` ${t('sites.requests.separator')} `),
);

async function copy(sql: string): Promise<void> {
  await ctx.platform.clipboard.writeText(sql);
  ctx.toasts.show({ kind: 'success', title: t('sites.requests.sqlCopied') });
}

function open(file: string, line: number): void {
  void ctx.commands
    .execute('shell.openInEditor', { payload: { path: editorPath(props.site.rootPath, file), line } })
    .catch(() => undefined);
}
</script>

<template>
  <div class="grid gap-3 p-3" data-testid="sites.requests.queries">
    <p class="text-text-2 text-xs" data-testid="sites.requests.queries.summary">{{ summary }}</p>
    <p
      v-if="nPlusOne > 0"
      class="bg-warning-soft text-warning flex items-center gap-2 rounded-[10px] px-3 py-2 text-xs font-medium"
      data-testid="sites.requests.queries.nPlusOne"
    >
      <Zap class="size-3.5 shrink-0" aria-hidden="true" />
      {{ t('sites.requests.nPlusOneHint', { n: nPlusOne }, nPlusOne) }}
    </p>
    <p v-if="request.truncated.queries" class="text-text-3 text-xs">
      {{ t('sites.requests.queriesTruncated') }}
    </p>
    <p v-if="lens.queries.length === 0" class="text-text-3 text-xs">
      {{ request.app ? t('sites.requests.noQueries') : t('sites.requests.noAppSide') }}
    </p>
    <div
      v-for="(query, i) in lens.queries"
      :key="query.index"
      class="border-line-faint grid gap-1.5 border-b pb-3 last:border-b-0"
      :data-testid="`sites.requests.query.${query.index}`"
    >
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <CommonChip class="tabular-nums">{{
          t('sites.requests.ms', { ms: query.event.timeMs.toFixed(1) })
        }}</CommonChip>
        <CommonBadge v-if="query.slow" tone="warning">{{ t('sites.requests.badge.slow') }}</CommonBadge>
        <CommonBadge v-if="query.groupId !== null" tone="danger">{{
          t('sites.requests.badge.nPlusOne')
        }}</CommonBadge>
        <CommonBadge v-else-if="query.duplicateOf !== null" tone="warning">{{
          t('sites.requests.badge.duplicate')
        }}</CommonBadge>
        <span class="text-text-3">{{ query.event.connection }}</span>
        <span class="ml-auto flex items-center gap-1">
          <CommonButton
            v-if="query.event.origin"
            size="xs"
            variant="ghost"
            :data-testid="`sites.requests.query.${query.index}.origin`"
            @click="open(query.event.origin.file, query.event.origin.line)"
          >
            <FileCode class="size-3" aria-hidden="true" />
            {{ `${query.event.origin.file}:${query.event.origin.line}` }}
          </CommonButton>
          <CommonButton
            v-if="explains[i]"
            size="xs"
            variant="ghost"
            :disabled-reason="
              explains[i] === 'on' ? undefined : t(`sites.requests.explain.off.${explains[i]}`)
            "
            :data-testid="`sites.requests.query.${query.index}.explain`"
            @click="explain(query)"
          >
            <Telescope class="size-3" aria-hidden="true" />
            {{ t('sites.requests.explain.action') }}
          </CommonButton>
          <CommonButton
            size="xs"
            variant="ghost"
            :data-testid="`sites.requests.query.${query.index}.copy`"
            @click="copy(query.event.sql)"
          >
            <Copy class="size-3" aria-hidden="true" />
            {{ t('sites.requests.copySql') }}
          </CommonButton>
        </span>
      </div>
      <pre class="bg-surface-2 overflow-x-auto rounded-[8px] p-2 font-mono text-xs whitespace-pre-wrap">{{
        query.event.sql
      }}</pre>
      <pre
        v-if="query.event.bindings.length > 0"
        class="text-text-2 overflow-x-auto font-mono text-xs whitespace-pre-wrap"
        >{{ JSON.stringify(query.event.bindings) }}</pre>
      <p v-if="query.event.altered" class="text-text-3 text-xs">{{ t('sites.requests.altered') }}</p>
    </div>
    <ConnectionPicker
      :request="picker.current.value?.request ?? null"
      testid="sites.picker"
      @answer="(pick) => picker.current.value?.resolve(pick)"
    />
  </div>
</template>

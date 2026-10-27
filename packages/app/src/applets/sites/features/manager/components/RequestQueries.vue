<script setup lang="ts">
import type { CapturedRequest } from '@suite/contracts';
import { Copy, FileCode } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { editorPath, lensOf, lensSummary } from '../composables/requests';

// A captured request's queries through the shared query lens (capture and snapshot design §7): the summary line, then
// each query with its badges (duplicate, N+1, slow), time, values and origin, which opens in the editor from the
// site's root. Copy SQL always; a query whose values were cut or redacted says so, as Explain would be wrong.
const props = defineProps<{ request: CapturedRequest; root: string }>();
const { t } = useI18n();
const ctx = useShell();
const settings = useSettingsStore();
const lens = computed(() => lensOf(props.request, settings.settings['code.lens.slowQueryMs']));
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
    .execute('shell.openInEditor', { payload: { path: editorPath(props.root, file), line } })
    .catch(() => undefined);
}
</script>

<template>
  <div class="grid gap-3 p-3" data-testid="sites.requests.queries">
    <p class="text-text-2 text-xs" data-testid="sites.requests.queries.summary">{{ summary }}</p>
    <p v-if="request.truncated.queries" class="text-text-3 text-xs">
      {{ t('sites.requests.queriesTruncated') }}
    </p>
    <p v-if="lens.queries.length === 0" class="text-text-3 text-xs">
      {{ request.app ? t('sites.requests.noQueries') : t('sites.requests.noAppSide') }}
    </p>
    <div
      v-for="query in lens.queries"
      :key="query.index"
      class="border-line grid gap-1 rounded-sm border p-2"
      :data-testid="`sites.requests.query.${query.index}`"
    >
      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <span class="text-text-2 font-mono">{{
          t('sites.requests.ms', { ms: query.event.timeMs.toFixed(1) })
        }}</span>
        <span v-if="query.slow" class="bg-warning-soft text-warning rounded-sm px-1">{{
          t('sites.requests.badge.slow')
        }}</span>
        <span v-if="query.groupId !== null" class="bg-danger-soft text-danger rounded-sm px-1">{{
          t('sites.requests.badge.nPlusOne')
        }}</span>
        <span v-else-if="query.duplicateOf !== null" class="bg-warning-soft text-warning rounded-sm px-1">{{
          t('sites.requests.badge.duplicate')
        }}</span>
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
      <pre class="bg-surface-2 overflow-x-auto rounded-sm p-2 font-mono text-xs whitespace-pre-wrap">{{
        query.event.sql
      }}</pre>
      <pre
        v-if="query.event.bindings.length > 0"
        class="text-text-2 overflow-x-auto font-mono text-xs whitespace-pre-wrap"
        >{{ JSON.stringify(query.event.bindings) }}</pre>
      <p v-if="query.event.altered" class="text-text-3 text-xs">{{ t('sites.requests.altered') }}</p>
    </div>
  </div>
</template>

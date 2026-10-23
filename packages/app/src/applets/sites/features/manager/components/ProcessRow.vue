<script setup lang="ts">
import type { Site, SiteProcess } from '@suite/contracts';
import { Play, RotateCw, Square } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { commandLine, isStarting, processActions, stateTone, uptime } from '../composables/view';
import { useSitesStore } from '../stores/sites';

// One process in the Overview (local sites design §11.1): state, where it comes from when that isn't detection (the
// recipe or the user's own, §10.1), the command as it runs, port, uptime, restarts, and its own Start, Restart or
// Stop. A crashed process shows its last lines with Restart, read once when it crashes.
const LAST_LINES = 50;
const props = defineProps<{ site: Site; process: SiteProcess }>();
const { t } = useI18n();
const ctx = useShell();
const store = useSitesStore();
const now = useNow();

const runtime = computed(() => props.site.runtime.processes[props.process.key] ?? null);
const state = computed(() => runtime.value?.state ?? 'stopped');
const port = computed(() => runtime.value?.port ?? null);
const command = computed(() => commandLine(props.process.argv, port.value ?? props.process.preferredPort));
const since = computed(() =>
  state.value === 'running' ? uptime(runtime.value?.since ?? null, now.value.getTime()) : null,
);
const actions = computed(() => processActions(state.value));
const id = computed(() => `sites.process.${props.process.key}`);

const lastLines = shallowRef<string[]>([]);
watch(
  state,
  async (current) => {
    if (current !== 'crashed') {
      lastLines.value = [];
      return;
    }
    const page = await ctx.core.sites.logs
      .read({ siteId: props.site.id, process: props.process.key, limit: LAST_LINES })
      .catch(() => null);
    if (page && state.value === 'crashed') lastLines.value = page.lines.map((line) => line.text);
  },
  { immediate: true },
);

const ACTION = {
  start: { icon: Play, run: () => store.start(props.site.id, props.process.key) },
  restart: { icon: RotateCw, run: () => store.restart(props.site.id, props.process.key) },
  stop: { icon: Square, run: () => store.stop(props.site.id, props.process.key) },
} as const;
</script>

<template>
  <li class="grid gap-1 py-1.5" :data-testid="id">
    <div class="flex min-w-0 items-center gap-2 text-xs">
      <span class="w-16 shrink-0 truncate font-medium" :title="process.key">{{ process.key }}</span>
      <StatusPill :tone="stateTone(state)" :label="t(`sites.state.${state}`)" :data-testid="`${id}.state`" />
      <CommonSpinner v-if="isStarting(state)" class="text-text-3 size-3" aria-hidden="true" />
      <CommonBadge
        v-if="process.origin !== 'detected'"
        variant="outline"
        class="text-text-2 shrink-0 px-1.5 py-0 text-[10px]"
        :data-testid="`${id}.origin`"
        >{{ t(`sites.overview.origin.${process.origin}`) }}</CommonBadge
      >
      <code class="text-text-2 min-w-0 flex-1 truncate font-mono" :title="command">{{ command }}</code>
      <span v-if="!process.enabled && state === 'stopped'" class="text-text-3 shrink-0">{{
        t('sites.overview.off')
      }}</span>
      <span
        v-if="port !== null"
        class="text-text-2 shrink-0 font-mono tabular-nums"
        :data-testid="`${id}.port`"
        >{{ t('sites.overview.port', { port }) }}</span
      >
      <span v-if="since" class="text-text-3 shrink-0 tabular-nums">{{
        t(`sites.uptime.${since.unit}`, { n: since.n })
      }}</span>
      <span
        v-if="(runtime?.restarts ?? 0) > 0"
        class="text-text-3 shrink-0"
        :data-testid="`${id}.restarts`"
        >{{ t('sites.overview.restarts', { n: runtime?.restarts ?? 0 }, runtime?.restarts ?? 0) }}</span
      >
      <span class="flex shrink-0 items-center">
        <CommonButton
          v-for="action in actions"
          :key="action"
          size="icon-xs"
          variant="ghost"
          class="text-text-2"
          :aria-label="t(`sites.overview.${action}`, { key: process.key })"
          :title="t(`sites.overview.${action}`, { key: process.key })"
          :data-testid="`${id}.${action}`"
          @click="ACTION[action].run()"
        >
          <component :is="ACTION[action].icon" class="size-3" aria-hidden="true" />
        </CommonButton>
      </span>
    </div>
    <p
      v-if="runtime?.problem"
      class="text-danger pl-[4.5rem] text-xs"
      role="status"
      :data-testid="`${id}.problem`"
    >
      {{ t(`sites.problem.${runtime.problem}`) }}
    </p>
    <pre
      v-if="lastLines.length > 0"
      tabindex="0"
      class="bg-surface-2 text-text-2 focus-visible:ring-ring ml-[4.5rem] max-h-48 overflow-auto rounded-md p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap outline-none focus-visible:ring-2"
      :aria-label="t('sites.overview.lastLines', { key: process.key })"
      :data-testid="`${id}.lastLines`"
      >{{ lastLines.join('\n') }}</pre>
  </li>
</template>

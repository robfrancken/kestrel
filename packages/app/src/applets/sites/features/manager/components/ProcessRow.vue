<script setup lang="ts">
import type { Site, SiteProcess } from '@suite/contracts';
import { ChevronRight } from '@lucide/vue';
import {
  CommonButton,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { commandLine, processActions, processNameKey, uptime } from '../composables/view';
import { useSitesStore } from '../stores/sites';

// One row of "What's running" (local sites design §11.1; UI-6 board "OutSite"; UI-12 item 7): a sentence, the process in
// words ("The queue worker", or the user's own key) and its state as a word, then where it comes from when that isn't
// detection (the recipe or the user's own, §10.1), and its own Start, Restart or Stop: Start or Restart stays in view
// when it is stopped or crashed, and a running process's Restart and Stop show on hover or focus. A problem says why
// under it. The command as it runs, port, uptime, restarts and a crashed process's last lines (read once when it
// crashes) fold under the row's Details, whose toggle shows on hover or focus as a setting row's does, and stays in view
// while it is open or the process has crashed.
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
const name = computed(() => {
  const key = processNameKey(props.process.key);
  return key === null ? props.process.key : t(key);
});
/** Start or Restart of a process that isn't running stays in view; a running one's show on hover or focus. */
const quiet = computed(() => state.value === 'running');
const open = shallowRef(false);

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
  start: () => store.start(props.site.id, props.process.key),
  restart: () => store.restart(props.site.id, props.process.key),
  stop: () => store.stop(props.site.id, props.process.key),
} as const;
</script>

<template>
  <li class="group border-line-faint border-b py-2.5" :data-testid="id">
    <CommonCollapsible v-model:open="open" class="grid gap-1">
      <div class="flex min-h-7 min-w-0 items-center gap-3">
        <span class="flex min-w-0 flex-1 items-baseline gap-2">
          <span class="flex min-w-0 items-baseline gap-1.5" :data-testid="`${id}.summary`">
            <span
              class="truncate"
              :class="state === 'stopped' ? 'text-text-2' : 'text-text'"
              :title="process.key"
              >{{ name }}</span
            >
            <span class="text-text-3" aria-hidden="true">{{ t('sites.header.separator') }}</span>
            <span
              class="shrink-0"
              :class="state === 'crashed' ? 'text-danger' : 'text-text-2'"
              :data-testid="`${id}.state`"
              >{{ t(`sites.state.${state}`) }}</span
            >
          </span>
          <span
            v-if="process.origin !== 'detected'"
            class="text-text-3 shrink-0 text-xs"
            :data-testid="`${id}.origin`"
            >{{ t(`sites.overview.origin.${process.origin}`) }}</span
          >
        </span>
        <CommonCollapsibleTrigger as-child>
          <button
            type="button"
            :data-testid="`${id}.details.toggle`"
            class="text-text-2 hover:text-text focus-visible:ring-ring/50 inline-flex shrink-0 items-center gap-0.5 rounded-sm text-xs whitespace-nowrap outline-none transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:ring-3 data-[state=open]:opacity-100 motion-reduce:transition-none"
            :class="state === 'crashed' ? '' : 'opacity-0'"
          >
            <ChevronRight
              aria-hidden="true"
              class="size-3 shrink-0 transition-transform motion-reduce:transition-none"
              :class="{ 'rotate-90': open }"
            />
            <span>{{ t('sites.overview.processDetails') }}</span>
          </button>
        </CommonCollapsibleTrigger>
        <span
          v-if="actions.length > 0"
          class="flex shrink-0 items-center gap-1"
          :class="quiet ? 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100' : ''"
        >
          <CommonButton
            v-for="action in actions"
            :key="action"
            size="xs"
            :variant="quiet ? 'ghost' : 'secondary'"
            :aria-label="t(`sites.overview.${action}`, { key: name })"
            :data-testid="`${id}.${action}`"
            @click="ACTION[action]()"
            >{{ t(`sites.overview.action.${action}`) }}</CommonButton
          >
        </span>
      </div>
      <p v-if="runtime?.problem" class="text-danger text-sm" role="status" :data-testid="`${id}.problem`">
        {{ t(`sites.problem.${runtime.problem}`) }}
      </p>
      <CommonCollapsibleContent class="grid gap-1" :data-testid="`${id}.details`">
        <p class="text-text-3 flex min-w-0 flex-wrap gap-x-2 text-xs">
          <code class="min-w-0 truncate font-mono" :title="command">{{ command }}</code>
          <span v-if="!process.enabled && state === 'stopped'">{{ t('sites.overview.off') }}</span>
          <span v-if="port !== null" class="font-mono tabular-nums" :data-testid="`${id}.port`">{{
            t('sites.overview.port', { port })
          }}</span>
          <span v-if="since" class="tabular-nums">{{ t(`sites.uptime.${since.unit}`, { n: since.n }) }}</span>
          <span v-if="(runtime?.restarts ?? 0) > 0" :data-testid="`${id}.restarts`">{{
            t('sites.overview.restarts', { n: runtime?.restarts ?? 0 }, runtime?.restarts ?? 0)
          }}</span>
        </p>
        <pre
          v-if="lastLines.length > 0"
          tabindex="0"
          class="bg-surface-2 text-text-2 focus-visible:ring-ring max-h-48 overflow-auto rounded-md p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap outline-none focus-visible:ring-2"
          :aria-label="t('sites.overview.lastLines', { key: process.key })"
          :data-testid="`${id}.lastLines`"
          >{{ lastLines.join('\n') }}</pre>
      </CommonCollapsibleContent>
    </CommonCollapsible>
  </li>
</template>

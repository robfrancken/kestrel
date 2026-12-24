<script setup lang="ts">
import type { Site, SiteProcess } from '@suite/contracts';
import { ChevronRight } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import {
  commandLine,
  processActions,
  processNameKey,
  stateTone,
  uptime,
  needsPackages,
  waitsForPhp,
} from '../composables/view';
import { useHealthStore } from '../stores/health';
import { useSitesStore } from '../stores/sites';

// One card of the Overview's processes (local sites design §11.1; board OutSite v2; UI-12 item 7): the process
// in words ("The queue worker", or the user's own key) with its command and port under it, and its state as a badge;
// then where it comes from when that isn't detection (the recipe or the user's own, §10.1), and its own Start, Restart
// or Stop: Start or Restart stays in view when it is stopped or crashed, and a running process's Restart and Stop show
// on hover or focus. A problem says why under it. The command as it runs, port, uptime, restarts and a crashed
// process's last lines (read once when it crashes) fold under the card's Details, whose toggle shows on hover or focus,
// and stays in view while it is open or the process has crashed. It shows or hides at once, with no fade: half faded,
// its text misses 4.5:1 (axe caught it fading in as a crashed state arrived). A running detected process whose row
// would show nothing until hovered has no row under its command (hunt 7): the row floats over the card's corner.
const LAST_LINES = 50;
const props = defineProps<{ site: Site; process: SiteProcess }>();
const { t } = useI18n();
const ctx = useShell();
const store = useSitesStore();
const health = useHealthStore();
const now = useNow();

const runtime = computed(() => props.site.runtime.processes[props.process.key] ?? null);
const state = computed(() => runtime.value?.state ?? 'stopped');
const port = computed(() => runtime.value?.port ?? null);
const command = computed(() => commandLine(props.process.argv, port.value ?? props.process.preferredPort));
const since = computed(() =>
  state.value === 'running' ? uptime(runtime.value?.since ?? null, now.value.getTime()) : null,
);
const actions = computed(() => processActions(state.value));
/**
 * Why Start and Restart can't run (Stop still can): the site has no PHP for this process, or this process runs the
 * Composer packages the ladder says aren't installed. Its notice above has the fix.
 */
const cantRun = computed(() => {
  if (waitsForPhp(props.site, props.process.argv)) return t('sites.overview.noPhp');
  if (health.packagesMissing(props.site.id) && needsPackages(props.site, props.process.argv))
    return t('sites.overview.noPackages');
  return null;
});
const id = computed(() => `sites.process.${props.process.key}`);
/** Under the name: the command's program and its first word, and the port it listens on. */
const brief = computed(() => {
  const short = commandLine(props.process.argv.slice(0, 3), port.value ?? props.process.preferredPort);
  return port.value === null ? short : `${short}${t('sites.header.separator')}:${port.value}`;
});
const name = computed(() => {
  const key = processNameKey(props.process.key);
  return key === null ? props.process.key : t(key);
});
/** Start or Restart of a process that isn't running stays in view; a running one's show on hover or focus. */
const quiet = computed(() => state.value === 'running');
const open = shallowRef(false);
/** Nothing in the row shows until hover or focus: it floats over the card's corner instead of taking a line. */
const floating = computed(
  () => quiet.value && props.process.origin === 'detected' && !open.value && !runtime.value?.problem,
);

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
  <li class="group flex min-w-0" :data-testid="id">
    <CommonCard class="relative min-w-0 flex-1 gap-0 px-[14px] py-3">
      <CommonCollapsible v-model:open="open" class="grid gap-2">
        <div class="flex min-w-0 items-center gap-2.5">
          <span class="min-w-0 flex-1" :data-testid="`${id}.summary`">
            <span
              class="block truncate font-medium"
              :class="state === 'stopped' ? 'text-text-2' : 'text-text'"
              :title="process.key"
              >{{ name }}</span
            >
            <span
              class="text-text-3 block truncate font-mono text-[calc(var(--suite-ui-font-size)*12/14)]"
              :title="brief"
              >{{ brief }}</span
            >
          </span>
          <CommonBadge :tone="stateTone(state)" :data-testid="`${id}.state`">{{
            t(`sites.state.${state}`)
          }}</CommonBadge>
        </div>
        <p
          v-if="runtime?.problem"
          class="text-danger m-0 text-xs"
          role="status"
          :data-testid="`${id}.problem`"
        >
          {{ t(`sites.problem.${runtime.problem}`) }}
        </p>
        <div
          class="flex min-h-7 min-w-0 items-center gap-2"
          :class="
            floating
              ? 'bg-card absolute right-[14px] bottom-2 pl-2 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
              : ''
          "
        >
          <span
            v-if="process.origin !== 'detected'"
            class="text-text-3 shrink-0 text-xs"
            :data-testid="`${id}.origin`"
            >{{ t(`sites.overview.origin.${process.origin}`) }}</span
          >
          <CommonCollapsibleTrigger as-child>
            <button
              type="button"
              :data-testid="`${id}.details.toggle`"
              class="text-text-2 hover:text-text focus-visible:ring-ring/50 inline-flex shrink-0 items-center gap-0.5 rounded-sm text-xs whitespace-nowrap outline-none group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:ring-3 data-[state=open]:opacity-100"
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
            class="ml-auto flex shrink-0 items-center gap-1"
            :class="quiet ? 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100' : ''"
          >
            <CommonButton
              v-for="action in actions"
              :key="action"
              size="xs"
              :variant="quiet ? 'ghost' : 'secondary'"
              :aria-label="t(`sites.overview.${action}`, { key: name })"
              :disabled-reason="action === 'stop' ? null : cantRun"
              :data-testid="`${id}.${action}`"
              @click="ACTION[action]()"
              >{{ t(`sites.overview.action.${action}`) }}</CommonButton
            >
          </span>
        </div>
        <CommonCollapsibleContent class="grid gap-1" :data-testid="`${id}.details`">
          <p class="text-text-3 m-0 flex min-w-0 flex-wrap gap-x-2 text-xs">
            <code class="min-w-0 truncate font-mono" :title="command">{{ command }}</code>
            <span v-if="!process.enabled && state === 'stopped'">{{ t('sites.overview.off') }}</span>
            <span v-if="port !== null" class="font-mono tabular-nums" :data-testid="`${id}.port`">{{
              t('sites.overview.port', { port })
            }}</span>
            <span v-if="since" class="tabular-nums">{{
              t(`sites.uptime.${since.unit}`, { n: since.n })
            }}</span>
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
    </CommonCard>
  </li>
</template>

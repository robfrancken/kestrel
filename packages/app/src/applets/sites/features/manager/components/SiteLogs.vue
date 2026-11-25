<script setup lang="ts">
import { APP_LOG, TASK_PROCESS_PREFIX, type Site, type SiteLogLine } from '@suite/contracts';
import { Copy, FolderOpen, Pause, Search, Trash2, TriangleAlert, WrapText } from '@lucide/vue';
import {
  CommonButton,
  CommonCard,
  CommonInput,
  CommonToggle,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, nextTick, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { RUN_LOG } from '../composables/branch';
import { IMAGE_RUN_LOG } from '../stores/image-run';
import { atBottom, filterLines, isErrorLine } from '../composables/log-buffer';
import { useSiteLogsStore } from '../stores/logs';
import { useManagerUiStore } from '../stores/ui';

// The Logs tab (local sites design §5.2, §10.4, §11.1; UI design pass v2, board OutLogs): the processes as a segmented
// switch (a Laravel site also has its Laravel log, a
// fix's task its own log, and a branch site its run log, §9.1), the followed log in a virtualised monospace view,
// Follow (on by default, paused once the user scrolls up, back on at the end), Copy, Delete log… (asks first; not for
// the Laravel log, the app's own file and read-only) and Reveal file. Scrolling to the top reads earlier lines. Wrap
// lines (hunt 7, the user's, kept by the store) wraps long lines instead of scrolling sideways; each row is then
// measured. Log text is the app's own output: it renders as text, never HTML.
const ROW_PX = 18;
const props = defineProps<{ site: Site }>();
const i18n = useI18n();
const { t } = i18n;
const ctx = useShell();
const logs = useSiteLogsStore();
const ui = useManagerUiStore();

const isTask = (key: string | null): key is string => key !== null && key.startsWith(TASK_PROCESS_PREFIX);
// A fix's task shows once it has run; the one the ladder just started shows before its first state arrives.
const keys = computed(() => [
  ...new Set([
    ...props.site.processes.map((p) => p.key),
    ...(props.site.kind === 'laravel' ? [APP_LOG] : []),
    ...Object.keys(props.site.runtime.processes).filter(isTask),
    ...(isTask(ui.logProcess) ? [ui.logProcess] : []),
    ...(props.site.branch === null ? [] : [RUN_LOG]),
    ...(props.site.image === null ? [] : [IMAGE_RUN_LOG]),
  ]),
]);
const process = computed(() =>
  ui.logProcess !== null && keys.value.includes(ui.logProcess) ? ui.logProcess : (keys.value[0] ?? null),
);
function label(key: string): string {
  if (key === RUN_LOG) return t('sites.logs.runLog');
  if (key === IMAGE_RUN_LOG) return t('sites.logs.imageRunLog');
  if (key === APP_LOG) return t('sites.logs.appLog');
  return i18n.te(`sites.logs.task.${key}`) ? t(`sites.logs.task.${key}`) : key;
}
const logPath = computed(() =>
  process.value === null ? null : (props.site.runtime.processes[process.value]?.logPath ?? null),
);

watch(
  [() => props.site.id, process],
  ([siteId, key]) => void (key === null ? logs.hide() : logs.show(siteId, key)),
  { immediate: true },
);
onBeforeUnmount(() => void logs.hide());
void logs.loadWrap();

const follow = shallowRef(true);
const scroller = useTemplateRef<HTMLElement>('scroller');
const lines = computed(() => logs.view.lines);
/** The filter field's text, and the lines it keeps (those loaded; earlier ones read as the user scrolls up). */
const filter = shallowRef('');
const shown = computed(() => filterLines(lines.value, filter.value));
// Why each disabled button is disabled (UI clarity, pass 2): its tooltip says so.
const why = computed(() => ({
  copy: lines.value.length === 0 ? t('sites.logs.why.empty') : undefined,
  clear:
    process.value === null
      ? t('sites.logs.why.none')
      : process.value === RUN_LOG || process.value === IMAGE_RUN_LOG
        ? t('sites.logs.why.runLog')
        : undefined,
  reveal: logPath.value === null ? t('sites.logs.why.noFile') : undefined,
}));
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: shown.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => ROW_PX,
    getItemKey: (index: number) => shown.value[index]?.offset ?? index,
    overscan: 20,
    initialRect: { width: 800, height: 600 },
  })),
);
// Rows measured at one width are stale at another.
watch(
  () => logs.wrap,
  () => void nextTick(() => virtualizer.value.measure()),
);

function toEnd(): void {
  const el = scroller.value;
  if (el) el.scrollTop = el.scrollHeight;
}

// New lines keep the end in view while following; an older page read above keeps the lines on screen where they were.
watch(lines, async (now, before) => {
  const first = before[0];
  const added = first === undefined ? -1 : now.indexOf(first);
  await nextTick();
  if (follow.value) toEnd();
  else if (added > 0 && scroller.value) scroller.value.scrollTop += added * ROW_PX;
});

function onScroll(): void {
  const el = scroller.value;
  if (!el) return;
  follow.value = atBottom(el);
  if (el.scrollTop < ROW_PX * 5) void logs.loadOlder();
}

function toggleFollow(): void {
  follow.value = !follow.value;
  if (follow.value) toEnd();
}

async function copy(): Promise<void> {
  const held: readonly SiteLogLine[] = lines.value;
  await ctx.platform.clipboard.writeText(held.map((line) => line.text).join('\n'));
  ctx.toasts.show({ kind: 'success', title: t('sites.logs.copied', { n: held.length }, held.length) });
}

/** Deletes the log file on disk, and its rotated copy, once the user confirms (UI clarity audit item 46). */
async function clear(): Promise<void> {
  if (process.value === null) return;
  const name = label(process.value);
  const confirmed = await ctx.dialogs.confirm({
    title: t('sites.logs.clearTitle', { process: name }),
    message: t('sites.logs.clearMessage', { process: name }),
    confirmLabel: t('sites.logs.clearConfirm'),
    destructive: true,
  });
  if (confirmed) await logs.clear();
}

function pick(value: unknown): void {
  if (typeof value === 'string' && value !== '') ui.logProcess = value;
}
</script>

<template>
  <!-- The log keeps room for a few lines: a window too short for them scrolls the tab instead. -->
  <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-8 py-3" data-testid="sites.logs">
    <div class="flex shrink-0 flex-wrap items-center gap-2">
      <CommonToggleGroup
        type="single"
        variant="outline"
        size="sm"
        :spacing="0"
        :model-value="process ?? ''"
        :aria-label="t('sites.logs.process')"
        data-testid="sites.logs.process"
        @update:model-value="pick"
      >
        <CommonToggleGroupItem
          v-for="key in keys"
          :key="key"
          :value="key"
          class="px-3 text-xs"
          :data-testid="`sites.logs.process.${key}`"
          >{{ label(key) }}</CommonToggleGroupItem
        >
      </CommonToggleGroup>
      <span class="ml-auto flex items-center gap-1.5">
        <span class="relative">
          <Search
            class="text-text-3 pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
            aria-hidden="true"
          />
          <CommonInput
            v-model="filter"
            type="search"
            class="h-8 w-48 pl-8 text-xs"
            :aria-label="t('sites.logs.filter')"
            :placeholder="t('sites.logs.filter')"
            data-testid="sites.logs.filter"
          />
        </span>
        <CommonToggle
          variant="outline"
          :model-value="logs.wrap"
          class="h-8 px-3 text-xs"
          data-testid="sites.logs.wrap"
          @update:model-value="(on: boolean) => logs.setWrap(on)"
        >
          <WrapText class="size-3.5" aria-hidden="true" />
          {{ t('sites.logs.wrap') }}
        </CommonToggle>
        <CommonButton
          size="sm"
          variant="outline"
          :aria-pressed="!follow"
          data-testid="sites.logs.follow"
          @click="toggleFollow"
        >
          <Pause class="size-3.5" aria-hidden="true" />
          {{ t('sites.logs.pause') }}
        </CommonButton>
        <CommonButton
          size="icon-sm"
          variant="ghost"
          :aria-label="t('sites.logs.copy')"
          :title="t('sites.logs.copy')"
          :disabled-reason="why.copy"
          data-testid="sites.logs.copy"
          @click="copy"
        >
          <Copy class="size-3.5" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          v-if="process !== APP_LOG"
          size="icon-sm"
          variant="ghost"
          :aria-label="t('sites.logs.clear')"
          :title="t('sites.logs.clear')"
          :disabled-reason="why.clear"
          data-testid="sites.logs.clear"
          @click="clear"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          size="icon-sm"
          variant="ghost"
          :aria-label="t('sites.logs.reveal')"
          :title="t('sites.logs.reveal')"
          :disabled-reason="why.reveal"
          data-testid="sites.logs.reveal"
          @click="logPath && ctx.platform.showItemInFolder(logPath)"
        >
          <FolderOpen class="size-3.5" aria-hidden="true" />
        </CommonButton>
      </span>
    </div>
    <CommonCard class="flex min-h-40 flex-1 flex-col gap-0 overflow-hidden p-0">
      <div
        ref="scroller"
        role="log"
        aria-live="off"
        tabindex="0"
        class="focus-visible:ring-ring min-h-0 flex-1 overflow-auto py-2 font-mono text-[12.5px] outline-none focus-visible:ring-2"
        :aria-label="t('sites.logs.view', { key: process === null ? '' : label(process) })"
        :data-wrap="logs.wrap"
        data-testid="sites.logs.view"
        @scroll.passive="onScroll"
      >
        <p
          v-if="logs.ready && lines.length === 0"
          class="text-text-3 p-3 font-sans text-xs"
          data-testid="sites.logs.empty"
        >
          {{ t('sites.empty.logs') }}
        </p>
        <div
          v-else
          class="relative min-w-full"
          :style="{ height: `${virtualizer.getTotalSize()}px`, width: logs.wrap ? '100%' : 'max-content' }"
        >
          <div
            v-for="item in virtualizer.getVirtualItems()"
            :key="String(item.key)"
            :ref="(el) => virtualizer.measureElement(el as HTMLElement | null)"
            :data-index="item.index"
            class="absolute top-0 left-0 flex min-w-full gap-2 px-4"
            :class="[
              isErrorLine(shown[item.index]?.text ?? '') ? 'bg-danger-soft text-danger' : 'text-text',
              logs.wrap
                ? 'w-full items-start whitespace-pre-wrap [overflow-wrap:anywhere]'
                : 'items-center whitespace-pre',
            ]"
            :style="{
              minHeight: `${ROW_PX}px`,
              lineHeight: `${ROW_PX}px`,
              transform: `translateY(${item.start}px)`,
            }"
            data-log-line
          >
            <TriangleAlert
              v-if="isErrorLine(shown[item.index]?.text ?? '')"
              class="mt-0.5 size-3.5 shrink-0"
              :aria-label="t('sites.logs.errorLine')"
            /><span v-text="shown[item.index]?.text ?? ''" />
          </div>
        </div>
      </div>
      <p
        class="text-text-3 border-line-faint flex shrink-0 items-center gap-2 border-t px-4 py-2 text-xs"
        data-testid="sites.logs.status"
      >
        <span class="size-1.5 rounded-full" :class="follow ? 'bg-success' : 'bg-text-3'" aria-hidden="true" />
        {{ t(follow ? 'sites.logs.following' : 'sites.logs.paused') }}
      </p>
    </CommonCard>
  </div>
</template>

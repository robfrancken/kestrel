<script setup lang="ts">
import { APP_LOG, TASK_PROCESS_PREFIX, type Site, type SiteLogLine } from '@suite/contracts';
import { ArrowDownToLine, Copy, FolderOpen, Trash2 } from '@lucide/vue';
import { CommonButton, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, nextTick, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { RUN_LOG } from '../composables/branch';
import { atBottom } from '../composables/log-buffer';
import { useSiteLogsStore } from '../stores/logs';
import { useManagerUiStore } from '../stores/ui';

// The Logs tab (local sites design §5.2, §10.4, §11.1): a process picker (a Laravel site also has its Laravel log, a
// fix's task its own log, and a branch site its run log, §9.1), the followed log in a virtualised monospace view,
// Follow (on by default, paused once the user scrolls up, back on at the end), Copy, Delete log… (asks first; not for
// the Laravel log, the app's own file and read-only) and Reveal file. Scrolling to the top reads earlier lines. Log
// text is the app's own output: it renders as text, never HTML.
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
  ]),
]);
const process = computed(() =>
  ui.logProcess !== null && keys.value.includes(ui.logProcess) ? ui.logProcess : (keys.value[0] ?? null),
);
function label(key: string): string {
  if (key === RUN_LOG) return t('sites.logs.runLog');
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

const follow = shallowRef(true);
const scroller = useTemplateRef<HTMLElement>('scroller');
const lines = computed(() => logs.view.lines);
// Why each disabled button is disabled (UI clarity, pass 2): its tooltip says so.
const why = computed(() => ({
  copy: lines.value.length === 0 ? t('sites.logs.why.empty') : undefined,
  clear:
    process.value === null
      ? t('sites.logs.why.none')
      : process.value === RUN_LOG
        ? t('sites.logs.why.runLog')
        : undefined,
  reveal: logPath.value === null ? t('sites.logs.why.noFile') : undefined,
}));
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: lines.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => ROW_PX,
    getItemKey: (index: number) => lines.value[index]?.offset ?? index,
    overscan: 20,
    initialRect: { width: 800, height: 600 },
  })),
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

function pick(event: Event): void {
  ui.logProcess = (event.target as HTMLSelectElement).value;
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2 px-4 py-3" data-testid="sites.logs">
    <div class="flex shrink-0 items-center gap-1.5">
      <label class="sr-only" for="sites-logs-process">{{ t('sites.logs.process') }}</label>
      <CommonNativeSelect
        id="sites-logs-process"
        :model-value="process ?? ''"
        class="h-8 w-40"
        data-testid="sites.logs.process"
        @change="pick"
      >
        <CommonNativeSelectOption v-for="key in keys" :key="key" :value="key">{{
          label(key)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <CommonButton
        size="sm"
        :variant="follow ? 'secondary' : 'ghost'"
        :aria-pressed="follow"
        data-testid="sites.logs.follow"
        @click="toggleFollow"
      >
        <ArrowDownToLine class="size-3.5" aria-hidden="true" />
        {{ t('sites.logs.follow') }}
      </CommonButton>
      <span class="ml-auto flex items-center gap-1">
        <CommonButton
          size="sm"
          variant="ghost"
          :disabled="lines.length === 0"
          :title="why.copy"
          data-testid="sites.logs.copy"
          @click="copy"
        >
          <Copy class="size-3.5" aria-hidden="true" />
          {{ t('sites.logs.copy') }}
        </CommonButton>
        <CommonButton
          v-if="process !== APP_LOG"
          size="sm"
          variant="ghost"
          :disabled="process === null || process === RUN_LOG"
          :title="why.clear"
          data-testid="sites.logs.clear"
          @click="clear"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
          {{ t('sites.logs.clear') }}
        </CommonButton>
        <CommonButton
          size="sm"
          variant="ghost"
          :disabled="logPath === null"
          :title="why.reveal"
          data-testid="sites.logs.reveal"
          @click="logPath && ctx.platform.showItemInFolder(logPath)"
        >
          <FolderOpen class="size-3.5" aria-hidden="true" />
          {{ t('sites.logs.reveal') }}
        </CommonButton>
      </span>
    </div>
    <div
      ref="scroller"
      role="log"
      aria-live="off"
      tabindex="0"
      class="bg-surface-2 focus-visible:ring-ring min-h-0 flex-1 overflow-auto rounded-md font-mono text-[11.5px] outline-none focus-visible:ring-2"
      :aria-label="t('sites.logs.view', { key: process === null ? '' : label(process) })"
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
        :style="{ height: `${virtualizer.getTotalSize()}px`, width: 'max-content' }"
      >
        <div
          v-for="item in virtualizer.getVirtualItems()"
          :key="String(item.key)"
          class="text-text-2 absolute top-0 left-0 min-w-full px-3 whitespace-pre"
          :style="{
            height: `${ROW_PX}px`,
            lineHeight: `${ROW_PX}px`,
            transform: `translateY(${item.start}px)`,
          }"
          data-log-line
          v-text="lines[item.index]?.text ?? ''"
        />
      </div>
    </div>
  </div>
</template>

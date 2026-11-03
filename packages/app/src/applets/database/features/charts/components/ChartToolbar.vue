<script setup lang="ts">
import { ChevronDown, ClipboardCopy, FileDown, Save, SlidersHorizontal, X } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { useShell } from '#app/shell/use-shell';
import type { ChartSession } from '../composables/session';

// The chart's toolbar (WP 5.15 plan §2.6, §2.8): the settings' toggle, which result it draws (with two or more), the
// chart or its data, Export ▾ and Copy ▾ (through the commands), Save chart (when the tab edits a saved query whose
// chart this isn't), and Close. No primary action.
const props = defineProps<{ session: ChartSession; configOpen: boolean }>();
const emit = defineEmits<{ 'toggle-config': [] }>();
const { t } = useI18n();
const id = useId();
const shell = useShell();
const run = (command: string) => void shell.commands.execute(command);
const { results, source, state, canSave } = props.session;
const showing = computed(() => state.value.show);
const ready = computed(() => props.session.status.value === 'ready');
// UI clarity: why Export and Copy are disabled (no chart is drawn yet), or null when they aren't.
const exportBlocked = computed(() => (ready.value ? null : t('charts.toolbar.noChart')));

const sourceModel = computed({
  get: () => source.value?.id ?? '',
  set: (value: unknown) => {
    if (typeof value === 'string') props.session.setSource(value);
  },
});

function pickShow(value: unknown): void {
  if (value === 'chart' || value === 'data') props.session.setShow(value);
}
</script>

<template>
  <div
    class="flex h-10 shrink-0 items-center gap-2 px-3"
    role="toolbar"
    :aria-label="t('charts.toolbar.label')"
  >
    <CommonButton
      variant="ghost"
      size="icon-sm"
      :aria-label="configOpen ? t('charts.config.hide') : t('charts.config.show')"
      :title="configOpen ? t('charts.config.hide') : t('charts.config.show')"
      :aria-pressed="configOpen"
      data-testid="charts.toolbar.config"
      @click="emit('toggle-config')"
    >
      <SlidersHorizontal class="size-3.5" />
    </CommonButton>
    <div v-if="results.length >= 2" class="flex items-center gap-1.5">
      <CommonLabel :for="`${id}-source`" class="text-xs">{{ t('charts.toolbar.source') }}</CommonLabel>
      <CommonNativeSelect
        :id="`${id}-source`"
        v-model="sourceModel"
        class="w-56"
        data-testid="charts.toolbar.source"
      >
        <CommonNativeSelectOption v-for="result in results" :key="result.id" :value="result.id">
          {{ visibleControls(result.title) }}
        </CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <CommonToggleGroup
      type="single"
      variant="outline"
      size="sm"
      :spacing="0"
      :model-value="showing"
      :disabled="!ready"
      :aria-label="t('charts.toolbar.mode')"
      data-testid="charts.toolbar.mode"
      @update:model-value="pickShow"
    >
      <CommonToggleGroupItem value="chart" class="px-2 text-xs" data-testid="charts.toolbar.mode.chart">
        {{ t('charts.toolbar.chart') }}
      </CommonToggleGroupItem>
      <CommonToggleGroupItem value="data" class="px-2 text-xs" data-testid="charts.toolbar.mode.data">
        {{ t('charts.toolbar.data') }}
      </CommonToggleGroupItem>
    </CommonToggleGroup>
    <div class="ml-auto flex items-center gap-2">
      <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
      <span
        class="inline-flex"
        :title="exportBlocked ?? undefined"
        :tabindex="exportBlocked ? 0 : undefined"
        data-testid="charts.toolbar.export.reason"
      >
        <CommonDropdownMenu>
          <CommonDropdownMenuTrigger as-child>
            <CommonButton
              variant="outline"
              size="sm"
              :disabled="exportBlocked !== null"
              data-testid="charts.toolbar.export"
            >
              <FileDown class="size-3.5" />{{ t('charts.toolbar.export') }}<ChevronDown class="size-3" />
            </CommonButton>
          </CommonDropdownMenuTrigger>
          <CommonDropdownMenuContent align="end">
            <CommonDropdownMenuItem data-testid="charts.export.svg" @select="run('charts.exportSvg')">
              {{ t('charts.export.svg') }}
            </CommonDropdownMenuItem>
            <CommonDropdownMenuItem data-testid="charts.export.png" @select="run('charts.exportPng')">
              {{ t('charts.export.png') }}
            </CommonDropdownMenuItem>
          </CommonDropdownMenuContent>
        </CommonDropdownMenu>
      </span>
      <span
        class="inline-flex"
        :title="exportBlocked ?? undefined"
        :tabindex="exportBlocked ? 0 : undefined"
        data-testid="charts.toolbar.copy.reason"
      >
        <CommonDropdownMenu>
          <CommonDropdownMenuTrigger as-child>
            <CommonButton
              variant="outline"
              size="sm"
              :disabled="exportBlocked !== null"
              data-testid="charts.toolbar.copy"
            >
              <ClipboardCopy class="size-3.5" />{{ t('charts.toolbar.copy') }}<ChevronDown class="size-3" />
            </CommonButton>
          </CommonDropdownMenuTrigger>
          <CommonDropdownMenuContent align="end">
            <CommonDropdownMenuItem data-testid="charts.copy.image" @select="run('charts.copyImage')">
              {{ t('charts.copy.image') }}
            </CommonDropdownMenuItem>
            <CommonDropdownMenuItem data-testid="charts.copy.data" @select="run('charts.copyData')">
              {{ t('charts.copy.data') }}
            </CommonDropdownMenuItem>
          </CommonDropdownMenuContent>
        </CommonDropdownMenu>
      </span>
      <CommonButton
        v-if="canSave"
        variant="outline"
        size="sm"
        data-testid="charts.toolbar.save"
        @click="session.saveToQuery()"
      >
        <Save class="size-3.5" />{{ t('charts.toolbar.save') }}
      </CommonButton>
      <CommonButton
        variant="ghost"
        size="icon-sm"
        :aria-label="t('charts.toolbar.close')"
        :title="t('charts.toolbar.close')"
        data-testid="charts.toolbar.close"
        @click="session.close()"
      >
        <X class="size-3.5" />
      </CommonButton>
    </div>
  </div>
</template>

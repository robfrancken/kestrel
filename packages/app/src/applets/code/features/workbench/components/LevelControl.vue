<script setup lang="ts">
import { CODE_RUN_LEVELS, type CodeRunLevel, type ProjectEnvironment } from '@suite/contracts';
import { CircleHelp } from '@lucide/vue';
import {
  CommonButton,
  CommonPopover,
  CommonPopoverContent,
  CommonPopoverTrigger,
  CommonSegmented,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { targetKey } from '../composables/target';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';

// The safety level of a run (query-lens design §5.1, §8 "Toolbar"; UI design pass v2, board "ComRun"): "Changes to
// data" as CommonSegmented, Kept (Write), Rolled back (Dry run) and Blocked (Read-only), with one help popover saying
// what the database does at each level and what it doesn't cover. A choice holds for the target it was made for. Only
// the levels on offer are segments. One level on offer (plain PHP offers only Write) is no choice: a plain line, with
// its reason beside it. Write in a protected environment wears
// its environment's tone. It is a radio group, so the arrow keys move the choice. In a narrow pane (container queries
// on the workbench) the label is for screen readers only.
const props = defineProps<{
  tab: WorkbenchTab;
  target: TargetChoice;
  level: CodeRunLevel;
  levels: readonly CodeRunLevel[];
  isProtected: boolean;
  environment: ProjectEnvironment | null;
}>();
const { t } = useI18n();
const tabs = useWorkbenchTabsStore();

/** The segments' order, as the board reads it: from the level that keeps changes to the one that allows none. */
const ORDER = [...CODE_RUN_LEVELS].reverse();
const id = computed(() => `code-level-${props.tab.id}`);
const limited = computed(() => props.levels.length < CODE_RUN_LEVELS.length);

function choose(value: string): void {
  const level = CODE_RUN_LEVELS.find((candidate) => candidate === value);
  if (level && props.levels.includes(level))
    tabs.update(props.tab.id, { level: { level, for: targetKey(props.target) } });
}

/** The levels on offer, as the segments; Write in a protected environment wears its environment's tone. */
const options = computed(() =>
  ORDER.filter((value) => props.levels.includes(value)).map((value) => {
    const tag = props.isProtected && value === 'write' ? props.environment?.tag : undefined;
    const tone: CommonStatusTone | undefined =
      tag === 'production' ? 'danger' : tag === 'staging' ? 'warning' : undefined;
    return { value, label: t(`code.level.short.${value}`), ...(tone ? { tone } : {}) };
  }),
);
/** The one level on offer, when there is only one. */
const only = computed(() => (options.value.length === 1 ? options.value[0] : undefined));
</script>

<template>
  <div class="flex items-center gap-2.5" :class="only ? 'min-w-0' : 'shrink-0'">
    <span
      :id="`${id}-label`"
      class="text-text-3 shrink-0 text-[calc(var(--suite-ui-font-size)*12.5/14)] @max-xl:sr-only"
      >{{ t('code.level.label') }}</span
    >
    <span class="shrink-0" data-testid="code.level.group" :data-value="level">
      <span v-if="only" class="text-text text-sm font-medium" data-testid="code.level.only">{{
        only.label
      }}</span>
      <CommonSegmented
        v-else
        :model-value="level"
        :options="options"
        :aria-labelledby="`${id}-label`"
        :aria-describedby="limited ? `${id}-limited` : undefined"
        :title="limited ? t('code.level.plainPhp') : undefined"
        data-testid="code.level"
        @update:model-value="choose"
      />
    </span>
    <span
      v-if="limited"
      :id="`${id}-limited`"
      :class="only ? 'text-text-3 min-w-0 text-xs @max-xl:sr-only' : 'sr-only'"
      data-testid="code.level.plainPhp"
      >{{ t('code.level.plainPhp') }}</span
    >
    <CommonPopover>
      <CommonPopoverTrigger as-child>
        <CommonButton
          variant="ghost"
          size="icon-xs"
          class="text-text-3 size-6 shrink-0"
          :aria-label="t('code.level.help')"
          :title="t('code.level.help')"
          data-testid="code.level.help"
        >
          <CircleHelp class="size-3.5" aria-hidden="true" />
        </CommonButton>
      </CommonPopoverTrigger>
      <CommonPopoverContent
        class="grid w-80 gap-3 p-3 text-xs"
        align="end"
        data-testid="code.level.helpPanel"
      >
        <section
          v-for="value in ORDER"
          :key="value"
          class="grid gap-0.5"
          :data-testid="`code.level.helpPanel.${value}`"
        >
          <h3 class="text-text font-medium">
            {{ t(`code.level.sentence.${value}`) }}
            <span class="text-text-3 ms-1 font-normal">{{ t(`code.level.${value}`) }}</span>
            <span v-if="value === level" class="text-text-3 ms-1 font-normal">{{
              t('code.level.current')
            }}</span>
          </h3>
          <p class="text-text-2">{{ t(`code.level.does.${value}`) }}</p>
          <p class="text-text-3">{{ t(`code.level.notCovered.${value}`) }}</p>
        </section>
        <p v-if="limited" class="text-text-2">{{ t('code.level.plainPhp') }}</p>
        <p class="text-text-3 border-line-faint border-t pt-2">{{ t('code.level.guard') }}</p>
      </CommonPopoverContent>
    </CommonPopover>
  </div>
</template>

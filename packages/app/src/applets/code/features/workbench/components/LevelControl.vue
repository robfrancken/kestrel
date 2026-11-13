<script setup lang="ts">
import { CODE_RUN_LEVELS, type CodeRunLevel, type ProjectEnvironment } from '@suite/contracts';
import { CircleHelp } from '@lucide/vue';
import { CommonButton, CommonPopover, CommonPopoverContent, CommonPopoverTrigger } from '@suite/ui-kit';
import { computed, type StyleValue } from 'vue';
import { useI18n } from 'vue-i18n';

import { targetKey } from '../composables/target';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';
import { SEGMENT, SEGMENT_STATE, SEGMENT_TRACK } from './segmented';

// The safety level of a run (query-lens design §5.1, §8 "Toolbar"; UI design pass v2, board "ComRun"): "Changes to
// data" as a segmented control, Kept (Write), Rolled back (Dry run) and Blocked (Read-only), with one help popover saying
// what the database does at each level and what it doesn't cover. A choice holds for the target it was made for. Plain
// PHP offers only Write, and says why. Write in a protected environment wears the environment's colour. The segments
// are a radio group: the arrow keys move the choice, as in any radio group. In a narrow pane (container queries on the
// workbench) the label is for screen readers only.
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

function choose(value: CodeRunLevel): void {
  if (props.levels.includes(value))
    tabs.update(props.tab.id, { level: { level: value, for: targetKey(props.target) } });
}

/** Arrow keys move the choice to the next level that's offered, and the focus with it. */
function onKey(event: KeyboardEvent): void {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
  if (step === 0) return;
  event.preventDefault();
  const offered = ORDER.filter((value) => props.levels.includes(value));
  const next = offered[(offered.indexOf(props.level) + step + offered.length) % offered.length];
  if (!next) return;
  choose(next);
  (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-level="${next}"]`)?.focus();
}

/** Write in a protected environment, drawn in that environment's colour (the design language's tokens). */
const writeStyle = computed<StyleValue>(() => {
  const tag = props.isProtected && props.level === 'write' ? props.environment?.tag : undefined;
  return tag
    ? {
        backgroundColor: `var(--env-${tag}-soft)`,
        color: `var(--env-${tag}-text)`,
        boxShadow: `inset 0 0 0 1px var(--env-${tag}-border)`,
      }
    : {};
});
</script>

<template>
  <div class="flex shrink-0 items-center gap-2.5" data-testid="code.level">
    <span
      :id="`${id}-label`"
      class="text-text-3 text-[calc(var(--suite-ui-font-size)*12.5/14)] @max-xl:sr-only"
      >{{ t('code.level.label') }}</span
    >
    <div
      role="radiogroup"
      :class="[SEGMENT_TRACK, 'inline-flex']"
      :aria-labelledby="`${id}-label`"
      :aria-describedby="limited ? `${id}-limited` : undefined"
      :title="limited ? t('code.level.plainPhp') : undefined"
      :data-value="level"
      data-testid="code.level.group"
      @keydown="onKey"
    >
      <button
        v-for="value in ORDER"
        :key="value"
        type="button"
        role="radio"
        :class="[
          SEGMENT,
          SEGMENT_STATE[value === level ? 'chosen' : 'idle'],
          'disabled:cursor-not-allowed disabled:opacity-50',
        ]"
        :style="value === level && value === 'write' ? writeStyle : undefined"
        :aria-checked="value === level"
        :tabindex="value === level ? 0 : -1"
        :disabled="!levels.includes(value)"
        :data-level="value"
        :data-testid="`code.level.${value}`"
        @click="choose(value)"
      >
        {{ t(`code.level.short.${value}`) }}
      </button>
    </div>
    <span v-if="limited" :id="`${id}-limited`" class="sr-only" data-testid="code.level.plainPhp">{{
      t('code.level.plainPhp')
    }}</span>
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

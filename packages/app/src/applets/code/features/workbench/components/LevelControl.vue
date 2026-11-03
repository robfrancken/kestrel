<script setup lang="ts">
import { CODE_RUN_LEVELS, type CodeRunLevel, type ProjectEnvironment } from '@suite/contracts';
import { CircleHelp, Eye, FlaskConical, PenLine } from '@lucide/vue';
import {
  CommonButton,
  CommonPopover,
  CommonPopoverContent,
  CommonPopoverTrigger,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed, type StyleValue } from 'vue';
import { useI18n } from 'vue-i18n';

import { targetKey } from '../composables/target';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';

// The safety level of a run (query-lens design §5.1, §8 "Toolbar"): Read-only · Dry run · Write, with one help
// popover saying what the database does at each level and what it doesn't cover. A choice holds for the target it was
// made for. Plain PHP offers only Write, and says why. Write in a protected environment wears the environment's colour.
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

const ICONS = { readOnly: Eye, dryRun: FlaskConical, write: PenLine } as const;
const id = computed(() => `code-level-${props.tab.id}`);
const limited = computed(() => props.levels.length < CODE_RUN_LEVELS.length);

function choose(value: unknown): void {
  // A single toggle group sends nothing when its pressed item is pressed again: the level stays.
  const level = CODE_RUN_LEVELS.find((candidate) => candidate === value);
  if (level && props.levels.includes(level))
    tabs.update(props.tab.id, { level: { level, for: targetKey(props.target) } });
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
  <div class="flex shrink-0 items-center gap-0.5" data-testid="code.level">
    <CommonToggleGroup
      type="single"
      variant="outline"
      size="sm"
      :spacing="0"
      :model-value="level"
      :aria-label="t('code.level.label')"
      :aria-describedby="limited ? `${id}-limited` : undefined"
      :title="limited ? t('code.level.plainPhp') : undefined"
      class="h-[30px]"
      data-testid="code.level.group"
      @update:model-value="choose"
    >
      <CommonToggleGroupItem
        v-for="value in CODE_RUN_LEVELS"
        :key="value"
        :value="value"
        :disabled="!levels.includes(value)"
        :title="levels.includes(value) ? undefined : t('code.level.plainPhp')"
        :aria-label="t(`code.level.${value}`)"
        class="h-[30px] min-w-7 gap-1 px-1.5 text-xs @xl:px-2"
        :style="value === 'write' ? writeStyle : undefined"
        :data-testid="`code.level.${value}`"
      >
        <component :is="ICONS[value]" class="size-3.5" aria-hidden="true" />
        <span class="@max-xl:sr-only">{{ t(`code.level.${value}`) }}</span>
      </CommonToggleGroupItem>
    </CommonToggleGroup>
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
        align="start"
        data-testid="code.level.helpPanel"
      >
        <section
          v-for="value in CODE_RUN_LEVELS"
          :key="value"
          class="grid gap-0.5"
          :data-testid="`code.level.helpPanel.${value}`"
        >
          <h3 class="text-text flex items-center gap-1.5 font-medium">
            <component :is="ICONS[value]" class="size-3.5" aria-hidden="true" />
            {{ t(`code.level.${value}`) }}
            <span v-if="value === level" class="text-text-3 font-normal">{{ t('code.level.current') }}</span>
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

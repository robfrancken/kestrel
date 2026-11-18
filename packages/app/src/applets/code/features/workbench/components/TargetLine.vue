<script setup lang="ts">
import type { CodeEnvironmentInfo, Project, ProjectEnvironment } from '@suite/contracts';
import { ChevronRight, Layers } from '@lucide/vue';
import { computed, useId } from 'vue';
import { I18nT, useI18n } from 'vue-i18n';

import { environmentPlace, folderName } from '../composables/target';
import type { WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';

// Where the scratchpad runs (UI design pass v2, board "ComRun"; run-code design §6): "Runs in", then a pill with the
// target's tile, its name (the Project, the folder, the local site, or plain PHP) and in grey the environment, the
// framework and how it runs (on this computer, in Docker, on a Server over SSH, in the local site). The pill opens the
// place dialog. The whole sentence ("Runs in Docker (laravel.test), in Local for shop.") describes it for screen
// readers and is its tooltip.
const props = defineProps<{
  tab: WorkbenchTab;
  target: TargetChoice;
  project: Project | null;
  environment: ProjectEnvironment | null;
  info: CodeEnvironmentInfo | null;
  /** Whether the target is a Laravel app; null while unknown. */
  laravel: boolean | null;
}>();
defineEmits<{ change: [] }>();
const { t } = useI18n();
const sentenceId = useId();

const place = computed(() => environmentPlace(props.info, t('code.target.noServer')));
const keypath = computed(() =>
  props.target.kind === 'environment'
    ? `code.target.sentence.${place.value.kind}`
    : `code.target.sentence.${props.target.kind}`,
);
const environmentKey = computed(() =>
  props.target.kind === 'environment' ? props.target.environmentKey : '',
);
const folder = computed(() => (props.target.kind === 'folder' ? props.target.path : ''));

/** The pill's name: the Project, the folder, the local site, or plain PHP. */
const name = computed(() => {
  switch (props.target.kind) {
    case 'environment':
      return props.project?.name ?? environmentKey.value;
    case 'folder':
      return folderName(folder.value);
    case 'site':
      return props.tab.title;
    default:
      return t('code.target.pill.plain');
  }
});
/** The grey words after it: the environment, the framework, then how it runs. */
const detail = computed(() => {
  const parts: string[] = [];
  if (props.target.kind === 'environment') parts.push(props.environment?.name ?? environmentKey.value);
  if (props.laravel === true) parts.push(t('code.target.pill.laravel'));
  if (props.target.kind === 'environment')
    parts.push(t(`code.target.pill.runner.${place.value.kind}`, place.value.params));
  else if (props.target.kind !== 'none') parts.push(t(`code.target.pill.runner.${props.target.kind}`));
  return parts.join(' · ');
});
</script>

<template>
  <div class="flex min-w-0 items-center gap-2.5">
    <span class="text-text-3 shrink-0 text-[calc(var(--suite-ui-font-size)*12.5/14)]" aria-hidden="true">{{
      t('code.target.runsIn')
    }}</span>
    <button
      type="button"
      class="focus-visible:ring-ring bg-background hover:bg-surface-2 inline-flex h-[34px] min-w-0 items-center gap-2 rounded-[9px] px-2.5 shadow-[0_0_0_1px_var(--border)] outline-none focus-visible:ring-2"
      :aria-label="t('code.target.triggerLabel', { name: tab.title })"
      :aria-describedby="sentenceId"
      data-testid="code.target.trigger"
      @click="$emit('change')"
    >
      <span data-testid="code.target" class="flex min-w-0 items-center gap-2">
        <span
          class="bg-info-soft text-info grid size-[22px] shrink-0 place-items-center rounded-[6px]"
          aria-hidden="true"
        >
          <Layers class="size-3" />
        </span>
        <span class="text-text shrink-0 font-medium" aria-hidden="true" data-testid="code.target.name">{{
          name
        }}</span>
        <span
          v-if="detail"
          class="text-text-3 truncate"
          aria-hidden="true"
          data-testid="code.target.detail"
          >{{ detail }}</span
        >
        <span :id="sentenceId" class="sr-only"
          ><I18nT :keypath="keypath" tag="span" scope="global">
            <template #environment>{{ environment?.name ?? environmentKey }}</template>
            <template #project>{{ project?.name ?? '' }}</template>
            <template #service>{{ place.params['service'] }}</template>
            <template #server>{{ place.params['server'] }}</template>
            <template #folder>{{ folderName(folder) }}</template>
            <template #name>
              <span data-testid="code.target.site">{{ tab.title }}</span>
            </template>
          </I18nT></span
        >
      </span>
      <ChevronRight class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { TIMELINE_KINDS, type Project, type TimelineFilter } from '@suite/contracts';
import { CommonNativeSelect, CommonNativeSelectOption, CommonSegmented } from '@suite/ui-kit';
import { brand } from '@suite/brand';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { appletLabel } from '../composables/labels';

// The Timeline tab's filters (suite principles §6; UI design pass v2, board ProjTimeline): the environment as a
// segmented control (Every environment, then each one), then applet, actor and kind as small selects; empty means all.
const props = defineProps<{ project: Project }>();
const filter = defineModel<TimelineFilter>({ required: true });
const { t } = useI18n();

type Field = keyof TimelineFilter;
/** One filter field as a select's value: '' is all. */
const field = (name: Field) =>
  computed({
    get: () => filter.value[name] ?? '',
    set: (value: string) => {
      const next: Record<string, string> = { ...filter.value };
      if (value === '') delete next[name];
      else next[name] = value;
      filter.value = next;
    },
  });
const environmentValue = field('environmentKey');
const appletValue = field('applet');
const actorValue = field('actor');
const kindValue = field('kind');
const applets = Object.keys(brand.applets);
/** The environment segments; `all` stands for no environment filter. */
const ALL = 'all';
const environments = computed(() => [
  { value: ALL, label: t('projects.timeline.filter.everyEnvironment') },
  ...props.project.environments.map((environment) => ({ value: environment.key, label: environment.name })),
]);
const chooseEnvironment = (value: string): void => {
  environmentValue.value = value === ALL ? '' : value;
};
</script>

<template>
  <div class="flex flex-wrap items-center gap-2" data-testid="projects.timeline.filters">
    <span data-testid="projects.timeline.filter.environment" :data-value="environmentValue">
      <CommonSegmented
        :model-value="environmentValue === '' ? ALL : environmentValue"
        :options="environments"
        :aria-label="t('projects.timeline.filter.environment')"
        class="max-w-full flex-wrap"
        data-testid="projects.timeline.filter.env"
        @update:model-value="chooseEnvironment"
      />
    </span>
    <CommonNativeSelect
      v-model="appletValue"
      class="h-8 w-auto text-xs"
      :aria-label="t('projects.timeline.filter.applet')"
      data-testid="projects.timeline.filter.applet"
    >
      <CommonNativeSelectOption value="">{{
        t('projects.timeline.filter.allApplets')
      }}</CommonNativeSelectOption>
      <CommonNativeSelectOption v-for="applet in applets" :key="applet" :value="applet">{{
        appletLabel(applet, t)
      }}</CommonNativeSelectOption>
    </CommonNativeSelect>
    <CommonNativeSelect
      v-model="actorValue"
      class="h-8 w-auto text-xs"
      :aria-label="t('projects.timeline.filter.actor')"
      data-testid="projects.timeline.filter.actor"
    >
      <CommonNativeSelectOption value="">{{
        t('projects.timeline.filter.allActors')
      }}</CommonNativeSelectOption>
      <CommonNativeSelectOption value="user">{{
        t('projects.timeline.actor.user')
      }}</CommonNativeSelectOption>
      <CommonNativeSelectOption value="agent">{{
        t('projects.timeline.filter.agents')
      }}</CommonNativeSelectOption>
    </CommonNativeSelect>
    <CommonNativeSelect
      v-model="kindValue"
      class="h-8 w-auto text-xs"
      :aria-label="t('projects.timeline.filter.kind')"
      data-testid="projects.timeline.filter.kind"
    >
      <CommonNativeSelectOption value="">{{
        t('projects.timeline.filter.allKinds')
      }}</CommonNativeSelectOption>
      <CommonNativeSelectOption v-for="kind in TIMELINE_KINDS" :key="kind" :value="kind">{{
        t(`projects.timeline.kind.${kind}`)
      }}</CommonNativeSelectOption>
    </CommonNativeSelect>
  </div>
</template>

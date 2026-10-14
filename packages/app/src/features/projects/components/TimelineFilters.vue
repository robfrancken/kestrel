<script setup lang="ts">
import { TIMELINE_KINDS, type Project, type TimelineFilter } from '@suite/contracts';
import { CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { brand } from '@suite/brand';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { appletLabel } from '../composables/labels';

// The Timeline tab's filters (suite principles §6): environment, applet, actor and kind; empty means all.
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
</script>

<template>
  <div class="flex flex-wrap gap-2" data-testid="projects.timeline.filters">
    <CommonNativeSelect
      v-model="environmentValue"
      :aria-label="t('projects.timeline.filter.environment')"
      data-testid="projects.timeline.filter.environment"
    >
      <CommonNativeSelectOption value="">{{
        t('projects.timeline.filter.allEnvironments')
      }}</CommonNativeSelectOption>
      <CommonNativeSelectOption
        v-for="environment in props.project.environments"
        :key="environment.key"
        :value="environment.key"
        >{{ environment.name }}</CommonNativeSelectOption
      >
    </CommonNativeSelect>
    <CommonNativeSelect
      v-model="appletValue"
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

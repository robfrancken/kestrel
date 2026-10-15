<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { HomeSectionDefinition } from '#app/shell/types';
import LazyFeatureComponent from '../LazyFeatureComponent.vue';

// One section of Home (home design §2): its heading and its one primary action, then the feature's component, or the
// short line that says it has nothing yet.
const props = defineProps<{ section: HomeSectionDefinition; navigateAway: () => void }>();
const { t } = useI18n();
const headingId = `home-section-${props.section.id}`;

function run(): void {
  const action = props.section.action;
  if (action)
    void Promise.resolve()
      .then(() => action.run())
      .catch(() => undefined);
}
</script>

<template>
  <section class="grid gap-2.5" :aria-labelledby="headingId" :data-testid="`home.section.${section.id}`">
    <header class="flex min-h-[28px] items-center gap-3">
      <h2 :id="headingId" class="text-caption text-text-3 font-semibold tracking-[0.06em] uppercase">
        {{ t(section.title) }}
      </h2>
      <CommonButton
        v-if="section.action"
        variant="outline"
        size="sm"
        class="ml-auto"
        :data-testid="`home.action.${section.id}`"
        @click="run"
      >
        {{ t(section.action.label) }}
      </CommonButton>
    </header>
    <p v-if="section.empty?.()" class="text-text-2 text-sm" :data-testid="`home.section.${section.id}.empty`">
      {{ section.emptyText ? t(section.emptyText) : '' }}
    </p>
    <LazyFeatureComponent v-else :loader="section.component" :component-props="{ navigateAway }" />
  </section>
</template>

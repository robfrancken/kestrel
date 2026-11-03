<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { ArrowRight, Plus } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { HomeSectionDefinition } from '#app/shell/types';
import LazyFeatureComponent from '../LazyFeatureComponent.vue';

// One section of Home (home design §2, approved canvas): its heading with a count and a link at the far end, then the
// feature's component, or, while it has nothing, a dashed line saying so with its one action.
const props = defineProps<{ section: HomeSectionDefinition; navigateAway: () => void }>();
const { t } = useI18n();
const headingId = `home-section-${props.section.id}`;
const count = computed(() => props.section.count?.() ?? 0);
const link = computed(() => {
  const link = props.section.link;
  if (!link || !(link.when?.() ?? true)) return null;
  const label = typeof link.label === 'function' ? link.label() : link.label;
  return { icon: link.icon, text: t(label, { ...link.params?.(), count: count.value }) };
});

/** Runs a section's action or link; a failure is the feature's to show, so Home stays as it is. */
function run(action: { run(): unknown } | undefined): void {
  if (action)
    void Promise.resolve()
      .then(() => action.run())
      .catch(() => undefined);
}
</script>

<template>
  <section class="min-w-0" :aria-labelledby="headingId" :data-testid="`home.section.${section.id}`">
    <header class="mb-3.5 flex h-[22px] items-center gap-2">
      <h2 :id="headingId" class="text-sm font-semibold tracking-[-0.006em]">{{ t(section.title) }}</h2>
      <span
        v-if="count > 0"
        class="text-text-3 text-xs tabular-nums"
        :data-testid="`home.section.${section.id}.count`"
        >{{ count }}</span
      >
      <CommonButton
        v-if="link"
        variant="ghost"
        class="text-text-2 hover:text-text ml-auto h-[22px] gap-[5px] px-1.5 text-xs font-medium [&_svg]:size-[13px]"
        :data-testid="`home.link.${section.id}`"
        @click="run(section.link)"
      >
        <Plus v-if="link.icon === 'add'" aria-hidden="true" />{{ link.text
        }}<ArrowRight v-if="link.icon === 'arrow'" aria-hidden="true" />
      </CommonButton>
    </header>
    <div
      v-if="section.empty?.()"
      class="border-line-strong flex min-h-[58px] items-center gap-4 rounded-xl border border-dashed px-4 py-2"
      :data-testid="`home.section.${section.id}.empty`"
    >
      <p class="text-text-2 text-data flex-1">{{ section.emptyText ? t(section.emptyText) : '' }}</p>
      <CommonButton
        v-if="section.action"
        variant="outline"
        :data-testid="`home.action.${section.id}`"
        @click="run(section.action)"
      >
        <Plus class="size-[13px]" aria-hidden="true" />{{ t(section.action.label) }}
      </CommonButton>
    </div>
    <LazyFeatureComponent v-else :loader="section.component" :component-props="{ navigateAway }" />
  </section>
</template>

<script setup lang="ts">
import type { SettingKey } from '@suite/contracts';
import { CommonMoreFold } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import LazyFeatureComponent from '#app/shell/components/LazyFeatureComponent.vue';
import type { SettingsSectionDefinition } from '#app/shell/types';
import { useGroupHeadings } from '../composables/headings';
import { useSettingText } from '../composables/search';
import SettingRow from './controls/SettingRow.vue';
import GroupHeading from './GroupHeading.vue';

// One section of a settings page (UI design pass §2): its own component, or a row per key with the section's rarely
// changed keys folded under "More: …", which names them, and small grey headings over its groups (UI-13). A search
// shows only the matching keys, none folded and with no group headings. The section's own heading shows where a page
// holds several sections, and in search results.
const props = defineProps<{
  section: SettingsSectionDefinition;
  /** The keys to show; the section's own keys when left out. */
  keys?: readonly SettingKey[];
  heading?: string;
  highlighted?: boolean;
}>();
const text = useSettingText();
const { t } = useI18n();

const searching = computed(() => props.keys !== undefined);
const shown = computed(() => props.keys ?? props.section.keys ?? []);
const folded = computed(() => (searching.value ? [] : (props.section.more ?? [])));
const main = computed(() => shown.value.filter((key) => !folded.value.includes(key)));
const groupHeading = useGroupHeadings(
  () => props.section,
  () => searching.value,
);
const moreLabel = computed(() =>
  t('settings.more', { names: folded.value.map((key) => text.label(key)).join(', ') }),
);
</script>

<template>
  <section
    :id="`settings-section-${section.id}`"
    :aria-label="heading ?? text.title(section)"
    :data-highlighted="highlighted || undefined"
    class="data-[highlighted]:bg-accent-soft -mx-3 flex scroll-mt-4 flex-col rounded-lg px-3 transition-colors duration-700 motion-reduce:transition-none"
    :data-testid="`settings.section.${section.id}`"
  >
    <h3 v-if="heading" class="text-text-3 mb-1 text-xs font-medium">{{ heading }}</h3>
    <LazyFeatureComponent v-if="section.component" :loader="section.component" />
    <template v-else>
      <template v-for="key in main" :key="key">
        <GroupHeading
          v-if="groupHeading(key)"
          :text="groupHeading(key) ?? ''"
          :nested="heading !== undefined"
          :data-testid="`settings.section.${section.id}.heading.${key}`"
        />
        <SettingRow :setting-key="key" />
      </template>
      <CommonMoreFold
        v-if="folded.length > 0"
        :label="moreLabel"
        class="border-line-faint border-b py-3"
        :data-testid="`settings.section.${section.id}.more`"
      >
        <SettingRow v-for="key in folded" :key="key" :setting-key="key" />
      </CommonMoreFold>
    </template>
  </section>
</template>

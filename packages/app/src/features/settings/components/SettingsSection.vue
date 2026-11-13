<script setup lang="ts">
import type { SettingKey } from '@suite/contracts';
import { CommonCard, CommonMoreFold } from '@suite/ui-kit';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import LazyFeatureComponent from '#app/shell/components/LazyFeatureComponent.vue';
import type { SettingsSectionDefinition } from '#app/shell/types';
import { useGroupHeadings } from '../composables/headings';
import { groupIcon, rowIcon } from '../composables/icons';
import { useSettingText } from '../composables/search';
import SettingRow from './controls/SettingRow.vue';
import GroupHeading from './GroupHeading.vue';

// One section of a settings page (UI design pass §2, Settings v2): its own component, or its groups as cards (UI-13),
// each with its name and a row per key, each row led by a grey tile in its page's icon; the section's rarely changed
// keys fold under "More: …", which names them, at the end of its last card. A search shows only the matching keys,
// in one card, none folded and with no group names. The section's own heading shows where a page holds several
// sections, and in search results.
const props = defineProps<{
  section: SettingsSectionDefinition;
  /** The rows' tile icon: their page's. */
  icon?: Component;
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
/** The section's groups, each from the key its heading starts at; the keys before the first heading, unnamed. */
const groups = computed(() => {
  const found: { heading: string | null; start: SettingKey; keys: SettingKey[] }[] = [];
  for (const key of main.value) {
    const heading = groupHeading(key);
    const last = found.at(-1);
    if (heading !== null || !last) found.push({ heading, start: key, keys: [key] });
    else last.keys.push(key);
  }
  return found;
});
const moreLabel = computed(() =>
  t('settings.more', { names: folded.value.map((key) => text.label(key)).join(', ') }),
);
</script>

<template>
  <section
    :id="`settings-section-${section.id}`"
    :aria-label="heading ?? text.title(section)"
    :data-highlighted="highlighted || undefined"
    class="data-[highlighted]:bg-accent-soft -mx-3 flex scroll-mt-4 flex-col gap-4 rounded-lg px-3 transition-colors duration-700 motion-reduce:transition-none"
    :data-testid="`settings.section.${section.id}`"
  >
    <h3 v-if="heading" class="text-text-3 mb-0 text-xs font-medium">{{ heading }}</h3>
    <LazyFeatureComponent v-if="section.component" :loader="section.component" />
    <template v-else>
      <CommonCard
        v-for="(group, index) in groups"
        :key="group.start"
        class="gap-0 px-4 py-1"
        :data-testid="`settings.section.${section.id}.group.${group.start}`"
      >
        <GroupHeading
          v-if="group.heading"
          :text="group.heading"
          :icon="groupIcon(section.headings?.[group.start] ?? '') ?? icon"
          :nested="heading !== undefined"
          :data-testid="`settings.section.${section.id}.heading.${group.start}`"
        />
        <SettingRow v-for="key in group.keys" :key="key" :setting-key="key" :icon="rowIcon(key) ?? icon" />
        <CommonMoreFold
          v-if="index === groups.length - 1 && folded.length > 0"
          :label="moreLabel"
          class="border-line-faint border-t py-3"
          :data-testid="`settings.section.${section.id}.more`"
        >
          <SettingRow v-for="key in folded" :key="key" :setting-key="key" :icon="rowIcon(key) ?? icon" />
        </CommonMoreFold>
      </CommonCard>
    </template>
  </section>
</template>

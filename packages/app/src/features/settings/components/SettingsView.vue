<script setup lang="ts">
import { CommonInput } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import LazyFeatureComponent from '#app/shell/components/LazyFeatureComponent.vue';
import { useShellInternal } from '#app/shell/use-shell';
import { searchSettings, useSettingText } from '../composables/search';
import { useSettingsUi } from '../composables/state';
import SettingRow from './controls/SettingRow.vue';
import ExportImport from './ExportImport.vue';
import SectionList from './SectionList.vue';

// The settings view (WP 2.7 item 1): every feature's sections (sorted by `order` by the registry), a search box
// that filters settings by label and key across sections, and the section on screen.
const shell = useShellInternal();
const ui = useSettingsUi();
const text = useSettingText();
const { t } = useI18n();

// A section behind a hidden setting shows only while that setting is on.
const sections = computed(() =>
  shell.registry.settingsSections.filter((s) => s.when?.(shell.settings.settings) ?? true),
);
const searching = computed(() => ui.query.value.trim() !== '');
const matches = computed(() => searchSettings(sections.value, ui.query.value, text));
const listed = computed(() => (searching.value ? matches.value.map((m) => m.section) : sections.value));
const active = computed(
  () => sections.value.find((s) => s.id === ui.section.value) ?? sections.value[0] ?? null,
);
/** What the right side shows: every match while searching, else the active section with all its keys. */
const shown = computed(() =>
  searching.value
    ? matches.value
    : active.value
      ? [{ section: active.value, keys: [...(active.value.keys ?? [])] }]
      : [],
);

function select(id: string): void {
  ui.query.value = '';
  ui.section.value = id;
}
</script>

<template>
  <div class="flex min-h-0 flex-1" data-testid="settings.view">
    <aside class="flex w-56 shrink-0 flex-col gap-3 overflow-y-auto border-r border-line-faint bg-frame p-3">
      <h2 class="text-title text-text px-2 font-semibold">{{ t('settings.title') }}</h2>
      <CommonInput
        v-model="ui.query.value"
        type="search"
        :placeholder="t('settings.search.placeholder')"
        :aria-label="t('settings.search.label')"
        data-testid="settings.search"
      />
      <SectionList :sections="listed" :active="searching ? null : (active?.id ?? null)" @select="select" />
      <div class="mt-auto">
        <ExportImport />
      </div>
    </aside>
    <div class="bg-surface-2 min-h-0 flex-1 overflow-y-auto p-6" data-testid="settings.content">
      <p
        v-if="searching && shown.length === 0"
        class="text-text-2 text-sm"
        data-testid="settings.search.empty"
      >
        {{ t('settings.search.empty', { query: ui.query.value.trim() }) }}
      </p>
      <section
        v-for="match in shown"
        :key="match.section.id"
        class="mb-8 flex flex-col gap-4"
        :data-testid="`settings.section.${match.section.id}`"
      >
        <h3 class="text-screen text-text font-semibold">{{ text.title(match.section) }}</h3>
        <LazyFeatureComponent v-if="match.section.component" :loader="match.section.component" />
        <template v-else>
          <SettingRow v-for="key in match.keys" :key="key" :setting-key="key" />
        </template>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { appletName, brand, type BrandAppletId } from '@suite/brand';
import { CommonInput } from '@suite/ui-kit';
import { computed, nextTick, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '#app/shell/use-shell';
import { pageOf, settingsPages, type SettingsPage } from '../composables/pages';
import { searchSettings, useSettingText } from '../composables/search';
import { useSettingsUi } from '../composables/state';
import ExportImport from './ExportImport.vue';
import PageList from './PageList.vue';
import SettingsSection from './SettingsSection.vue';

// Settings as a page (UI design pass §2; WP 2.7 item 1): the index of pages on the left, in five groups, under "Find
// a setting", which filters settings by label and key across every page; the page on the right. A suite-wide section
// is a page of its own; an applet's sections share its page, with an "On this page" line of anchors. Opening at a
// section of such a page scrolls to it and highlights it.
const shell = useShellInternal();
const ui = useSettingsUi();
const text = useSettingText();
const i18n = useI18n();
const { t } = i18n;
const content = useTemplateRef<HTMLElement>('content');

// A section behind a hidden setting shows only while that setting is on.
const sections = computed(() =>
  shell.registry.settingsSections.filter((s) => s.when?.(shell.settings.settings) ?? true),
);
const pages = computed(() =>
  settingsPages(
    sections.value,
    shell.registry.appletOf.settingsSection,
    shell.registry.applets.map((a) => a.id),
  ),
);
const active = computed(() => pageOf(pages.value, ui.section.value) ?? pages.value[0] ?? null);
const searching = computed(() => ui.query.value.trim() !== '');
const matches = computed(() => searchSettings(sections.value, ui.query.value, text));

const appletTitle = (id: string): string =>
  Object.hasOwn(brand.applets, id) ? appletName(id as BrandAppletId) : id;
function pageTitle(page: SettingsPage): string {
  if (page.applet !== null) return appletTitle(page.applet);
  const [section] = page.sections;
  return section ? text.title(section) : page.id;
}
const description = computed(() => {
  const key = `settings.pageDescription.${active.value?.id ?? ''}`;
  return active.value && i18n.te(key) ? t(key) : null;
});
/** A search result's heading: its page, and its section when the page holds several. */
function resultHeading(id: string): string {
  const page = pageOf(pages.value, id);
  if (!page) return id;
  const section = page.sections.find((s) => s.id === id);
  return page.sections.length > 1 && section
    ? `${pageTitle(page)} › ${text.title(section)}`
    : pageTitle(page);
}

function select(id: string): void {
  ui.query.value = '';
  ui.section.value = id;
}

// Opening at a section of a shared page scrolls to it and highlights it for a moment; a page starts at its top.
const highlighted = shallowRef<string | null>(null);
let fade: ReturnType<typeof setTimeout> | undefined;
watch(
  [() => ui.section.value, active],
  async ([target, page]) => {
    await nextTick();
    const section = page && page.sections.length > 1 ? page.sections.find((s) => s.id === target) : undefined;
    if (!section) {
      content.value?.scrollTo?.({ top: 0 });
      return;
    }
    document.getElementById(`settings-section-${section.id}`)?.scrollIntoView?.({ block: 'start' });
    highlighted.value = section.id;
    clearTimeout(fade);
    fade = setTimeout(() => (highlighted.value = null), 1600);
  },
  { immediate: true },
);
onBeforeUnmount(() => clearTimeout(fade));

function jump(id: string): void {
  document.getElementById(`settings-section-${id}`)?.scrollIntoView?.({ block: 'start' });
}
</script>

<template>
  <div class="bg-surface-1 flex min-h-0 flex-1" data-testid="settings.view">
    <aside class="border-line-faint flex w-60 shrink-0 flex-col gap-4 overflow-y-auto border-r px-4 py-7">
      <h2 class="text-text px-2.5 text-xl font-semibold tracking-tight">{{ t('settings.title') }}</h2>
      <CommonInput
        v-model="ui.query.value"
        type="search"
        :placeholder="t('settings.search.placeholder')"
        :aria-label="t('settings.search.label')"
        data-testid="settings.search"
      />
      <PageList
        :pages="pages"
        :active="searching ? null : (active?.id ?? null)"
        :title="pageTitle"
        @select="select"
      />
      <div class="mt-auto">
        <ExportImport />
      </div>
    </aside>
    <div
      ref="content"
      class="min-h-0 flex-1 overflow-y-auto px-12 pt-10 pb-14"
      data-testid="settings.content"
    >
      <div class="flex max-w-[600px] flex-col gap-9">
        <template v-if="searching">
          <p v-if="matches.length === 0" class="text-text-2 text-sm" data-testid="settings.search.empty">
            {{ t('settings.search.empty', { query: ui.query.value.trim() }) }}
          </p>
          <SettingsSection
            v-for="match in matches"
            :key="match.section.id"
            :section="match.section"
            :keys="match.keys"
            :heading="resultHeading(match.section.id)"
          />
        </template>
        <template v-else-if="active">
          <header class="flex flex-col gap-1.5" :data-testid="`settings.page.${active.id}`">
            <h2 class="text-text text-2xl font-semibold tracking-tight" data-testid="settings.page.title">
              {{ pageTitle(active) }}
            </h2>
            <p v-if="description" class="text-text-2 text-sm" data-testid="settings.page.description">
              {{ description }}
            </p>
            <p
              v-if="active.sections.length > 1"
              class="text-text-2 mt-2 flex flex-wrap items-center gap-x-1.5 text-xs"
              data-testid="settings.page.anchors"
            >
              <span>{{ t('settings.onThisPage') }}</span>
              <template v-for="(section, index) in active.sections" :key="section.id">
                <span v-if="index > 0" aria-hidden="true" class="before:content-['·']" />
                <a
                  :href="`#settings-section-${section.id}`"
                  class="text-text underline decoration-current/25 underline-offset-[3px] hover:decoration-current"
                  :data-testid="`settings.anchor.${section.id}`"
                  @click.prevent="jump(section.id)"
                  >{{ text.title(section) }}</a
                >
              </template>
            </p>
          </header>
          <SettingsSection
            v-for="section in active.sections"
            :key="section.id"
            :section="section"
            :heading="active.sections.length > 1 ? text.title(section) : undefined"
            :highlighted="highlighted === section.id"
          />
        </template>
      </div>
    </div>
  </div>
</template>

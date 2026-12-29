<script setup lang="ts">
import { appletDescriptor, type BrandAppletId } from '@suite/brand';
import { Search } from '@lucide/vue';
import { CommonInput } from '@suite/ui-kit';
import { useEventListener } from '@vueuse/core';
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { brandAppletName } from '#app/shared/applet-name';
import LazyFeatureComponent from '#app/shell/components/LazyFeatureComponent.vue';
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
// section of such a page scrolls to it and highlights it. A page's header holds its actions on the right (UI-13). It
// is the shell's page `settings`: the app's sidebar, or Escape, goes back to where you were.
const shell = useShellInternal();
const ui = useSettingsUi();
const text = useSettingText();
const i18n = useI18n();
const { t } = i18n;
const content = useTemplateRef<HTMLElement>('content');
// UI hunt 3 (#12): the page opens with the focus in its search, so typing finds a setting at once (⌘, among others).
const search = useTemplateRef<{ $el: HTMLElement }>('search');
onMounted(() => search.value?.$el.focus());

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

const appletTitle = (id: string): string => brandAppletName(id) ?? id;
function pageTitle(page: SettingsPage): string {
  if (page.applet !== null) return appletTitle(page.applet);
  const [section] = page.sections;
  return section ? text.title(section) : page.id;
}
/** The page's own sentence, else an applet's descriptor from brand.json ("Run code"). */
const description = computed(() => {
  const page = active.value;
  if (!page) return null;
  const key = `settings.pageDescription.${page.id}`;
  if (i18n.te(key)) return t(key);
  return page.applet !== null && brandAppletName(page.applet) !== null
    ? appletDescriptor(page.applet as BrandAppletId)
    : null;
});
/** The page header's actions (UI-13): its first section's, such as Accounts' "Add an account". */
const actions = computed(() => active.value?.sections[0]?.actions ?? null);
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

/** An open dialog or menu above the page: Escape is theirs to close. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
/**
 * Escape leaves the page, wherever the focus is, unless something used it first (the key recorder) or a dialog or menu
 * is open on top of it.
 */
useEventListener(document, 'keydown', (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector(OVERLAY)) return;
  shell.featureContext.pages.back();
});

// The title bar names the page on screen after Settings (board PatTitleBar: "Settings / Appearance").
watch(
  () => (active.value ? pageTitle(active.value) : null),
  (title) => shell.featureContext.pages.section(title),
  { immediate: true },
);

// Opening at a section of a shared page scrolls to it and highlights it for a moment; a page starts at its top, also
// when its first section shares its id ({applet.sites}' and {applet.review}'s), so picking it in the index never
// scrolls past its title.
const highlighted = shallowRef<string | null>(null);
let fade: ReturnType<typeof setTimeout> | undefined;
watch(
  [() => ui.section.value, active],
  async ([target, page]) => {
    await nextTick();
    const section =
      page && page.sections.length > 1 && target !== page.id
        ? page.sections.find((s) => s.id === target)
        : undefined;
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
    <!-- 256 px at the default 14 px text, growing with it, so a picked page's name in medium weight stays on one line
         ("Protected environments"; 16rem is only 224 px, since a rem is the text size). -->
    <aside
      class="border-line-faint flex w-[calc(var(--suite-ui-font-size)*256/14)] shrink-0 flex-col gap-4 overflow-y-auto border-r px-4 py-7"
    >
      <h1 class="text-text px-2.5 text-xl font-semibold tracking-tight">{{ t('settings.title') }}</h1>
      <!-- The soft field of board SetGeneral: 32 px at the default text size, a search icon inside it. -->
      <div class="relative">
        <Search
          class="text-text-3 pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
          aria-hidden="true"
        />
        <CommonInput
          ref="search"
          v-model="ui.query.value"
          type="search"
          class="bg-background h-[calc(var(--suite-ui-font-size)*32/14)] rounded-[9px] pl-9 text-xs"
          :placeholder="t('settings.search.placeholder')"
          :aria-label="t('settings.search.label')"
          data-testid="settings.search"
        />
      </div>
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
      class="page-panel min-h-0 flex-1 overflow-y-auto pt-10 pb-14"
      data-testid="settings.content"
    >
      <div class="flex flex-col gap-6">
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
            <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <div class="flex min-w-64 flex-1 flex-col gap-1">
                <h2
                  class="text-text m-0 text-[calc(var(--suite-ui-font-size)*22/14)] font-semibold tracking-tight"
                  data-testid="settings.page.title"
                >
                  {{ pageTitle(active) }}
                </h2>
                <p v-if="description" class="text-text-2 m-0 text-xs" data-testid="settings.page.description">
                  {{ description }}
                </p>
              </div>
              <div v-if="actions" class="flex items-center gap-2" data-testid="settings.page.actions">
                <LazyFeatureComponent :loader="actions" />
              </div>
            </div>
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

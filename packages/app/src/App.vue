<script setup lang="ts">
import { CommonConfigProvider, CommonSonner, useCommonLabels } from '@suite/ui-kit';
import { useMutationObserver } from '@vueuse/core';
import { computed, ref, watchEffect } from 'vue';
import { useI18n } from 'vue-i18n';

import DevGallery from './dev/DevGallery.vue';
import { useDevGalleryRoute } from './dev/route';
import { directionOf } from './i18n/language';
import AppSidebar from './shell/components/AppSidebar.vue';
import CommandPalette from './shell/components/CommandPalette.vue';
import DialogHost from './shell/components/DialogHost.vue';
import HomeView from './shell/components/HomeView.vue';
import LazyFeatureComponent from './shell/components/LazyFeatureComponent.vue';
import PageHost from './shell/components/PageHost.vue';
import ReconnectBanner from './shell/components/ReconnectBanner.vue';
import ShellLayout from './shell/components/ShellLayout.vue';
import StatusBar from './shell/components/StatusBar.vue';
import TitleBar from './shell/components/TitleBar.vue';
import WelcomeHost from './shell/components/WelcomeHost.vue';
import { DATABASE_APPLET } from './shell/stores/workspace';
import { useShellInternal } from './shell/use-shell';

const shell = useShellInternal();
const gallery = useDevGalleryRoute();
const { t, locale } = useI18n();
// The shown language's direction (WP 5.22 §3.7): html's `dir` mirrors the layout, this mirrors reka-ui's menus,
// popovers and sliders, whose own direction doesn't read html's.
const dir = computed(() => directionOf(locale.value));
// The words ui-kit's own parts say, such as a dialog's close button, in the interface language, for every Vue app in
// the window (features mount some dialogs as apps of their own).
watchEffect(() => {
  useCommonLabels().value = { close: t('shell.dialog.close') };
});
// Toasts follow the window's light or dark theme: vue-sonner paints its own light colours unless told, and the theme
// is html's .dark class, which the theme service sets (the hunt of 2026-11-17).
const html = document.documentElement;
const dark = ref(html.classList.contains('dark'));
useMutationObserver(html, () => (dark.value = html.classList.contains('dark')), { attributeFilter: ['class'] });
const appletTitle = computed(() => {
  const applet = shell.registry.applets.find((a) => a.id === shell.workspace.activeApplet);
  return applet ? t(applet.title) : '';
});
const page = computed(() =>
  shell.workspace.page ? (shell.registry.pages.get(shell.workspace.page.id) ?? null) : null,
);
// The main landmark's name: Home's or the page's; a workspace has the applet's title as its heading instead.
const mainLabel = computed(() =>
  page.value ? t(page.value.title) : shell.workspace.home ? t('shell.home.title') : undefined,
);
// The database applet shows its connection workspace once a connection is active (spec 01 §5.1). A later applet shows its
// welcome view until its own spec defines its workspace.
const showWorkspace = computed(
  () => shell.workspace.activeApplet === DATABASE_APPLET && shell.workspace.activeConnectionId !== null,
);
</script>

<template>
  <CommonConfigProvider :dir="dir">
    <!-- The window's frame clips rather than hides what overflows it: a hidden overflow still scrolls when focus or
       scrollIntoView reaches past it, which slid the title bar out of the window (the hunt of 2026-11-17). -->
    <div
      class="bg-frame text-foreground relative flex h-screen flex-col overflow-clip text-[length:var(--suite-ui-font-size,14px)]"
      data-testid="shell.root"
    >
      <TitleBar v-if="!gallery" />
      <ReconnectBanner />
      <DevGallery v-if="gallery" />
      <div v-else class="flex min-h-0 flex-1">
        <AppSidebar />
        <!-- The main landmark, the white content panel right of the sidebar (UI design pass, UI-1); a workspace gets
           the applet's title as its level-one heading, as the welcome view, Home and a page have one of their own (WP
           3.6, A11Y-9, A11Y-10). Home or a page covers the applet, which stays mounted and laid out behind it, hidden
           and inert, so nothing it holds is lost and its panels keep their sizes (home design §2). -->
        <main
          class="bg-surface-2 border-line-faint relative me-2 mb-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[calc(var(--suite-radius-panel)+4px)] border"
          :aria-label="mainLabel"
          :data-testid="`shell.applet.${shell.workspace.activeApplet}`"
        >
          <div
            class="flex min-h-0 min-w-0 flex-1 flex-col"
            :class="{ invisible: shell.workspace.covered }"
            :inert="shell.workspace.covered"
            data-testid="shell.applet.view"
          >
            <template v-if="showWorkspace">
              <h1 class="sr-only">{{ appletTitle }}</h1>
              <ShellLayout />
            </template>
            <WelcomeHost v-else />
          </div>
          <!-- The panel's last row, under the applet. It shows with the workspace; behind Home or a page, which cover it,
             it stays laid out, hidden and inert like the applet view, so leaving them shifts nothing. -->
          <StatusBar
            v-if="showWorkspace"
            :class="{ invisible: shell.workspace.covered }"
            :inert="shell.workspace.covered"
          />
          <PageHost v-if="page" :page="page" :params="shell.workspace.page?.params" />
          <HomeView v-else-if="shell.workspace.home" />
        </main>
      </div>
      <CommandPalette />
      <DialogHost />
      <LazyFeatureComponent
        v-for="(overlay, index) in shell.registry.overlays"
        :key="index"
        :loader="overlay"
      />
      <CommonSonner :theme="dark ? 'dark' : 'light'" />
    </div>
  </CommonConfigProvider>
</template>

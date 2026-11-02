<script setup lang="ts">
import { CommonConfigProvider, CommonSonner, useCommonLabels } from '@suite/ui-kit';
import { computed, watchEffect } from 'vue';
import { useI18n } from 'vue-i18n';

import DevGallery from './dev/DevGallery.vue';
import { useDevGalleryRoute } from './dev/route';
import { directionOf } from './i18n/language';
import AppletSwitcher from './shell/components/AppletSwitcher.vue';
import CommandPalette from './shell/components/CommandPalette.vue';
import DialogHost from './shell/components/DialogHost.vue';
import EnvironmentHairline from './shell/components/EnvironmentHairline.vue';
import HomeView from './shell/components/HomeView.vue';
import LazyFeatureComponent from './shell/components/LazyFeatureComponent.vue';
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
const appletTitle = computed(() => {
  const applet = shell.registry.applets.find((a) => a.id === shell.workspace.activeApplet);
  return applet ? t(applet.title) : '';
});
// The database applet shows its connection workspace once a connection is active (spec 01 §5.1). A later applet shows its
// welcome view until its own spec defines its workspace.
const showWorkspace = computed(
  () => shell.workspace.activeApplet === DATABASE_APPLET && shell.workspace.activeConnectionId !== null,
);
</script>

<template>
  <CommonConfigProvider :dir="dir">
    <div
      class="bg-frame text-foreground relative flex h-screen flex-col overflow-hidden text-[length:var(--suite-ui-font-size,13px)]"
      data-testid="shell.root"
    >
      <EnvironmentHairline />
      <TitleBar v-if="!gallery" />
      <ReconnectBanner />
      <DevGallery v-if="gallery" />
      <div v-else class="flex min-h-0 flex-1">
        <AppletSwitcher />
        <!-- The main landmark; a workspace gets the applet's title as its level-one heading, as the welcome view
           and Home have one of their own (WP 3.6, A11Y-9, A11Y-10). Home covers the applet, which stays mounted and
           laid out behind it, hidden and inert, so nothing it holds is lost and its panels keep their sizes (home
           design §2). -->
        <main
          class="relative flex min-h-0 min-w-0 flex-1 flex-col"
          :aria-label="shell.workspace.home ? t('shell.home.title') : undefined"
          :data-testid="`shell.applet.${shell.workspace.activeApplet}`"
        >
          <div
            class="flex min-h-0 min-w-0 flex-1 flex-col"
            :class="{ invisible: shell.workspace.home }"
            :inert="shell.workspace.home"
            data-testid="shell.applet.view"
          >
            <template v-if="showWorkspace">
              <h1 class="sr-only">{{ appletTitle }}</h1>
              <ShellLayout />
            </template>
            <WelcomeHost v-else />
          </div>
          <!-- The applet column's last row, under the applet, so the rail always runs to the window's bottom and nothing
             on it moves when the bar comes and goes. It shows with the workspace; behind Home, which covers it, it
             stays laid out, hidden and inert like the applet view, so leaving Home shifts nothing. -->
          <StatusBar
            v-if="showWorkspace"
            :class="{ invisible: shell.workspace.home }"
            :inert="shell.workspace.home"
          />
          <HomeView v-if="shell.workspace.home" />
        </main>
      </div>
      <CommandPalette />
      <DialogHost />
      <LazyFeatureComponent
        v-for="(overlay, index) in shell.registry.overlays"
        :key="index"
        :loader="overlay"
      />
      <CommonSonner />
    </div>
  </CommonConfigProvider>
</template>

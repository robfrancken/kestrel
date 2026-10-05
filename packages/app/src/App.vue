<script setup lang="ts">
import { CommonSonner } from '@suite/ui-kit';
import { computed } from 'vue';

import DevGallery from './dev/DevGallery.vue';
import { useDevGalleryRoute } from './dev/route';
import AccentStrip from './shell/components/AccentStrip.vue';
import AppletSwitcher from './shell/components/AppletSwitcher.vue';
import CommandPalette from './shell/components/CommandPalette.vue';
import DialogHost from './shell/components/DialogHost.vue';
import ReconnectBanner from './shell/components/ReconnectBanner.vue';
import ShellLayout from './shell/components/ShellLayout.vue';
import WelcomeHost from './shell/components/WelcomeHost.vue';
import { DATABASE_APPLET } from './shell/stores/workspace';
import { useShellInternal } from './shell/use-shell';

const shell = useShellInternal();
const gallery = useDevGalleryRoute();
// Database shows its connection workspace once a connection is active (spec 01 §5.1). A later applet shows its
// welcome view until its own spec defines its workspace.
const showWorkspace = computed(
  () => shell.workspace.activeApplet === DATABASE_APPLET && shell.workspace.activeConnectionId !== null,
);
</script>

<template>
  <div
    class="bg-background text-foreground flex h-screen flex-col overflow-hidden text-[length:var(--ft-ui-font-size,13px)]"
    data-testid="shell.root"
  >
    <AccentStrip />
    <ReconnectBanner />
    <DevGallery v-if="gallery" />
    <div v-else class="flex min-h-0 flex-1">
      <AppletSwitcher v-if="shell.registry.applets.length > 1" />
      <div
        class="flex min-h-0 min-w-0 flex-1 flex-col"
        :data-testid="`shell.applet.${shell.workspace.activeApplet}`"
      >
        <ShellLayout v-if="showWorkspace" />
        <WelcomeHost v-else />
      </div>
    </div>
    <CommandPalette />
    <DialogHost />
    <CommonSonner />
  </div>
</template>

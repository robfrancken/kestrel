<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import { computed } from 'vue';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useShellInternal } from '../use-shell';
import InsetPanel from './InsetPanel.vue';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

// The applet on screen's welcome view (spec 03 §4.1): the database applet's comes from the connections feature and shows
// while no connection is active. A suite-wide feature's welcome view is the fallback. It sits on the inset panel, as
// the workspace does (design-language design §3 item 3).
const shell = useShellInternal();
const { t } = useI18n();
const welcome = computed(
  () =>
    shell.registry.welcomeViews.get(shell.workspace.activeApplet) ??
    shell.registry.welcomeViews.get(null) ??
    null,
);
</script>

<template>
  <InsetPanel :flush="shell.registry.applets.length <= 1">
    <div class="flex min-h-0 flex-1 flex-col" data-testid="shell.welcome">
      <LazyFeatureComponent v-if="welcome" :key="shell.workspace.activeApplet" :loader="welcome" />
      <EmptyState
        v-else
        :title="t('shell.welcome.title')"
        :description="t('shell.welcome.body')"
        :action="{ label: t('shell.command.commandPalette'), commandId: 'app.commandPalette' }"
      />
    </div>
  </InsetPanel>
</template>

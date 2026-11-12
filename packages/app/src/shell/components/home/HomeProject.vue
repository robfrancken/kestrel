<script setup lang="ts">
import { CommonButton, CommonNotice, CommonPageHeader, CommonStatusLine } from '@suite/ui-kit';
import { ChevronRight } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { appletLabel } from '#app/shell/applet-label';
import type { HomeNotice, HomeProjectDefinition } from '#app/shell/types';
import { useShellInternal } from '#app/shell/use-shell';
import LazyFeatureComponent from '../LazyFeatureComponent.vue';

// Home for the window's Project (UI design pass §3, board Home): the Project's name and its environments in words, with
// a quiet Project settings button; at most one notice, for the most important thing that needs you; one row per applet
// with its state in one sentence, the whole row opening the applet; then the Project's recent work.
const props = defineProps<{ name: string; summary: string; definition: HomeProjectDefinition }>();
const shell = useShellInternal();
const { t } = useI18n();

const tools = computed(() =>
  shell.registry.applets.map((applet) => {
    const label = appletLabel(applet, t);
    return {
      id: applet.id,
      label,
      state: shell.home.tools.get(applet.id)?.state() ?? {
        text: label.descriptor ?? t(applet.title),
      },
    };
  }),
);

/** The first failure in applet order, else the first thing that needs you. */
const notice = computed<{ applet: string; notice: HomeNotice } | null>(() => {
  const all = shell.registry.applets.flatMap((applet) => {
    const notice = shell.home.tools.get(applet.id)?.notice?.() ?? null;
    return notice ? [{ applet: applet.id, notice }] : [];
  });
  return all.find((n) => n.notice.tone === 'failed') ?? all[0] ?? null;
});

function run(commandId: string, args?: unknown): void {
  void shell.commands.execute(commandId, args).catch(() => undefined);
}

/** Runs the notice's action, then shows its applet; a failure is the feature's to show, so Home stays. */
function act(shown: { applet: string; notice: HomeNotice }): void {
  void Promise.resolve()
    .then(() => shown.notice.action.run())
    .then(() => shell.commands.execute('app.switchApplet', { appletId: shown.applet }))
    .catch(() => undefined);
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-[680px] flex-col gap-10 self-start px-6 pt-12 pb-14 sm:px-12">
    <CommonPageHeader :menu-label="t('shell.home.more')" data-testid="home.header">
      <template #title>
        <span translate="no" data-testid="home.title">{{ props.name }}</span>
      </template>
      <template #status>
        <p class="text-text-2 m-0 text-lg" data-testid="home.summary">{{ props.summary }}</p>
      </template>
      <template #actions>
        <CommonButton
          variant="secondary"
          data-testid="home.action.projectSettings"
          @click="props.definition.openSettings()"
          >{{ t('shell.home.projectSettings') }}</CommonButton
        >
      </template>
    </CommonPageHeader>

    <CommonNotice
      v-if="notice"
      :tone="notice.notice.tone"
      :data-applet="notice.applet"
      data-testid="home.notice"
    >
      {{ notice.notice.text }}
      <template #action>
        <CommonButton variant="outline" size="sm" data-testid="home.notice.action" @click="act(notice)">{{
          t(notice.notice.action.label)
        }}</CommonButton>
      </template>
    </CommonNotice>

    <section class="flex flex-col" aria-labelledby="home-tools" data-testid="home.section.tools">
      <h2 id="home-tools" class="text-text-3 mb-1.5 text-xs font-medium">
        {{ t('shell.home.tools', { project: props.name }) }}
      </h2>
      <ul role="list" class="flex flex-col">
        <li v-for="tool in tools" :key="tool.id" class="border-line-faint border-b">
          <CommonButton
            variant="ghost"
            class="hover:bg-surface-3 dark:hover:bg-surface-3 -mx-3 h-auto min-h-[56px] w-[calc(100%+var(--spacing)*6)] justify-start gap-4 rounded-lg px-3 py-3 text-left font-normal whitespace-normal"
            :data-testid="`home.tool.${tool.id}`"
            @click="run('app.switchApplet', { appletId: tool.id })"
          >
            <span
              class="text-text w-[120px] shrink-0 truncate font-medium"
              :translate="tool.label.isName ? 'no' : undefined"
              >{{ tool.label.name }}</span
            >
            <CommonStatusLine
              v-if="tool.state.tone"
              :tone="tool.state.tone"
              class="flex-1"
              :data-testid="`home.tool.${tool.id}.state`"
              >{{ tool.state.text }}</CommonStatusLine
            >
            <span v-else class="text-text-2 min-w-0 flex-1" :data-testid="`home.tool.${tool.id}.state`">{{
              tool.state.text
            }}</span>
            <ChevronRight class="text-text-3 size-4 shrink-0" aria-hidden="true" />
          </CommonButton>
        </li>
      </ul>
    </section>

    <LazyFeatureComponent v-if="props.definition.activity" :loader="props.definition.activity" />
  </div>
</template>

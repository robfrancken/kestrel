<script setup lang="ts">
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonListCard,
  CommonListRow,
  CommonMetaLine,
  CommonNotice,
  CommonPageHeader,
  CommonStatTile,
} from '@suite/ui-kit';
import { Settings } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { appletLabel } from '#app/shell/applet-label';
import type { HomeEnvironment, HomeNotice, HomeProjectDefinition } from '#app/shell/types';
import { useShellInternal } from '#app/shell/use-shell';
import LazyFeatureComponent from '../LazyFeatureComponent.vue';

// Home for the window's Project (UI design pass §3, board Home v2): the Project's name, its folder and how many
// environments it has, with the Project button; at most one notice, for the most important thing that needs you; a
// stat tile for each applet that counts something, each opening its applet; one card per environment; then "Jump back
// in", one row per applet with its state, the whole row opening the applet, beside the Project's recent work. Facts are
// words: a meta line under the name, an applet's icon bare beside it, its state as plain text unless it has a tone
// (calm-UI pass, 2026-12-30: no tiles or chips). A project
// file that can't be read is that notice, before any applet's, with the Project page as its fix; a state too long for its
// row truncates, whole in its tooltip (the hunt of 2026-11-17).
const props = defineProps<{
  name: string;
  folder: string;
  environments: HomeEnvironment[];
  definition: HomeProjectDefinition;
  /** The Project's file doesn't read, so its environments are the last good ones. */
  fileError?: boolean;
}>();
const shell = useShellInternal();
const { t } = useI18n();

const tools = computed(() =>
  shell.registry.applets.map((applet) => {
    const label = appletLabel(applet, t);
    const tool = shell.home.tools.get(applet.id);
    return {
      id: applet.id,
      icon: applet.icon,
      label,
      state: tool?.state() ?? { text: label.descriptor ?? t(applet.title) },
      stat: tool?.stat?.() ?? null,
    };
  }),
);
const stats = computed(() =>
  tools.value.flatMap((tool) => (tool.stat ? [{ ...tool, stat: tool.stat }] : [])),
);

/** The first failure in applet order, else the first thing that needs you. */
const notice = computed<{ applet: string; notice: HomeNotice } | null>(() => {
  const all = shell.registry.applets.flatMap((applet) => {
    const notice = shell.home.tools.get(applet.id)?.notice?.() ?? null;
    return notice ? [{ applet: applet.id, notice }] : [];
  });
  return all.find((n) => n.notice.tone === 'failed') ?? all[0] ?? null;
});

function open(appletId: string): void {
  void shell.commands.execute('app.switchApplet', { appletId }).catch(() => undefined);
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
  <div class="page-panel flex flex-col gap-5 self-start pt-7 pb-14">
    <CommonPageHeader :menu-label="t('shell.home.more')" class="items-center" data-testid="home.header">
      <template #title>
        <span class="text-[calc(var(--suite-ui-font-size)*22/14)]" translate="no" data-testid="home.title">{{
          props.name
        }}</span>
      </template>
      <template #status>
        <CommonMetaLine class="mt-1 text-sm">
          <span class="break-all" translate="no" data-testid="home.folder">{{ props.folder }}</span>
          <span data-testid="home.summary">{{
            t('shell.home.environments', { count: props.environments.length }, props.environments.length)
          }}</span>
        </CommonMetaLine>
      </template>
      <template #actions>
        <CommonButton
          variant="outline"
          data-testid="home.action.projectSettings"
          @click="props.definition.openSettings()"
        >
          <Settings aria-hidden="true" />{{ t('shell.home.project') }}
        </CommonButton>
      </template>
    </CommonPageHeader>

    <CommonNotice v-if="props.fileError" tone="failed" data-testid="home.fileError">
      {{ t('shell.home.fileError') }}
      <template #action>
        <CommonButton
          variant="outline"
          size="sm"
          data-testid="home.fileError.open"
          @click="props.definition.openSettings()"
          >{{ t('shell.home.fileErrorOpen') }}</CommonButton
        >
      </template>
    </CommonNotice>
    <CommonNotice
      v-else-if="notice"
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

    <!-- Four to a row, as board Home draws them, so one alone is one tile wide, not the whole row. -->
    <div v-if="stats.length > 0" class="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="home.stats">
      <CommonStatTile
        v-for="tool in stats"
        :key="tool.id"
        :value="tool.stat.value"
        :label="tool.stat.label"
        interactive
        :data-testid="`home.stat.${tool.id}`"
        @click="open(tool.id)"
      >
        <CommonBadge v-if="tool.stat.badge" :tone="tool.stat.badge.tone ?? 'neutral'">{{
          tool.stat.badge.text
        }}</CommonBadge>
        <span v-else-if="tool.stat.fact" class="text-text-2 max-w-full truncate text-xs" translate="no">{{
          tool.stat.fact
        }}</span>
      </CommonStatTile>
    </div>

    <ul v-if="props.environments.length > 0" role="list" class="m-0 flex list-none flex-wrap gap-2.5 p-0">
      <li v-for="environment in props.environments" :key="environment.key" class="flex min-w-[180px] flex-1">
        <CommonCard
          class="flex-1 flex-row items-center gap-2.5 p-3.5"
          :data-testid="`home.environment.${environment.key}`"
        >
          <span
            class="size-2 shrink-0 rounded-full"
            :style="{ background: `var(--env-${environment.tag})` }"
            aria-hidden="true"
          />
          <span class="text-text flex-1 truncate font-medium" translate="no">{{ environment.name }}</span>
          <CommonBadge
            v-if="environment.current"
            tone="neutral"
            :data-testid="`home.environment.${environment.key}.current`"
            >{{ t('shell.home.workingHere') }}</CommonBadge
          >
        </CommonCard>
      </li>
    </ul>

    <div class="grid grid-cols-1 items-start gap-4 md:grid-cols-[1.5fr_1fr]">
      <CommonListCard :title="t('shell.home.jumpBackIn')" data-testid="home.section.tools">
        <ul role="list" class="m-0 flex list-none flex-col p-0">
          <li v-for="tool in tools" :key="tool.id">
            <CommonListRow interactive :data-testid="`home.tool.${tool.id}`" @click="open(tool.id)">
              <template #lead>
                <component :is="tool.icon" class="text-text-2 size-4 shrink-0" aria-hidden="true" />
              </template>
              <template #title>
                <span :translate="tool.label.isName ? 'no' : undefined">{{ tool.label.name }}</span>
              </template>
              <template #meta>
                <CommonBadge
                  v-if="tool.state.tone"
                  :tone="tool.state.tone"
                  class="max-w-full"
                  :title="tool.state.text"
                  :data-testid="`home.tool.${tool.id}.state`"
                  ><span class="min-w-0 truncate">{{ tool.state.text }}</span></CommonBadge
                >
                <span
                  v-else
                  class="text-text-2 flex min-w-0 text-xs"
                  :title="tool.state.text"
                  :data-testid="`home.tool.${tool.id}.state`"
                  ><span class="min-w-0 truncate">{{ tool.state.text }}</span></span
                >
              </template>
            </CommonListRow>
          </li>
        </ul>
      </CommonListCard>

      <LazyFeatureComponent v-if="props.definition.activity" :loader="props.definition.activity" />
    </div>
  </div>
</template>

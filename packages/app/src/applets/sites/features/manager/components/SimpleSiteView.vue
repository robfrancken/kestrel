<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { ExternalLink, Globe, Play, Square, TriangleAlert } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonChip, CommonIconTile, CommonSpinner } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { openInBrowser } from '../composables/commands';
import { checkText, firstIssue, rungAction } from '../composables/health';
import { prepareAndStart } from '../composables/prepare';
import { actOnRung } from '../composables/rung';
import { isActive, stateTone } from '../composables/view';
import { useHealthStore } from '../stores/health';
import { useSitesStore } from '../stores/sites';

// Simple mode (local sites Phase 3 plan §3.6, sites.simpleMode; UI design pass v2, board OutSimple): the site's tile,
// name and state, the first failing rung as one strip with its fix, one large Start (Open while it runs), then its
// address and Details. Start walks the ladder's actions in order, each behind its usual
// approval, then starts. The recipe, the processes, their ports and the whole ladder are behind Details.
const props = defineProps<{ site: Site }>();
const emit = defineEmits<{ details: [] }>();
const { t } = useI18n();
const health = useHealthStore();
const sites = useSitesStore();
const busy = shallowRef(false);
watch(
  () => [props.site.id, props.site.runtime.state] as const,
  ([siteId]) => void health.load(siteId),
  { immediate: true },
);

const state = computed(() => props.site.runtime.state);
const running = computed(() => isActive(state.value));
const issue = computed(() => (health.siteId === props.site.id ? firstIssue(health.checks) : null));
const action = computed(() => (issue.value === null ? null : rungAction(issue.value)));
// Why Start and the fix are off (UI clarity, pass 2), the first reason that holds: their tooltip says so.
const busyWhy = computed(() => (busy.value ? t('sites.simple.why.starting') : undefined));
const startWhy = computed(
  () =>
    busyWhy.value ??
    (props.site.missing ? t('sites.header.missing', { path: props.site.rootPath }) : undefined),
);

async function start(): Promise<void> {
  busy.value = true;
  try {
    await prepareAndStart(props.site);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section
    class="mx-auto grid w-full max-w-[620px] content-start justify-items-center gap-4 px-6 pt-16 pb-10"
    data-testid="sites.simple"
  >
    <CommonIconTile applet="sites" :size="44"><Globe aria-hidden="true" /></CommonIconTile>
    <h2 class="text-text text-[calc(var(--suite-ui-font-size)*26/14)] font-semibold">{{ site.name }}</h2>
    <CommonBadge :tone="stateTone(state)" data-testid="sites.simple.state">{{
      t(`sites.state.${state}`)
    }}</CommonBadge>
    <p
      v-if="site.runtime.suspended"
      class="text-text-2 text-sm"
      role="status"
      data-testid="sites.simple.suspended"
    >
      {{ t('sites.header.suspended') }}
    </p>
    <div
      v-if="issue"
      class="flex w-full flex-wrap items-center gap-3 rounded-[12px] px-4 py-3"
      :class="issue.state === 'problem' ? 'bg-danger-soft' : 'bg-warning-soft'"
    >
      <CommonIconTile :size="32" :tone="issue.state === 'problem' ? 'danger' : 'warning'"
        ><TriangleAlert aria-hidden="true"
      /></CommonIconTile>
      <p
        class="min-w-0 flex-1 text-sm font-medium"
        :class="issue.state === 'problem' ? 'text-danger' : 'text-warning'"
        data-testid="sites.simple.problem"
      >
        {{ checkText((key, values) => t(key, values), issue) }}
      </p>
      <CommonButton
        v-if="action"
        size="sm"
        :disabled-reason="busyWhy"
        data-testid="sites.simple.fix"
        @click="actOnRung(site.id, issue)"
        >{{
          t(action.kind === 'copy' ? 'sites.simple.copy' : `sites.simple.fixAction.${action.action}`)
        }}</CommonButton
      >
    </div>
    <p v-else-if="health.siteId === site.id" class="text-text-2 text-sm" data-testid="sites.simple.ready">
      {{ t('sites.simple.ready') }}
    </p>
    <div class="flex flex-wrap items-center justify-center gap-2">
      <template v-if="running">
        <CommonButton
          v-if="site.url"
          size="lg"
          class="px-6 text-base"
          data-testid="sites.simple.url"
          @click="openInBrowser(site)"
        >
          <ExternalLink class="size-4" aria-hidden="true" />
          {{ t('sites.simple.open') }}
        </CommonButton>
        <CommonButton
          variant="outline"
          size="lg"
          data-testid="sites.simple.stop"
          @click="sites.stop(site.id)"
        >
          <Square class="size-4" aria-hidden="true" />
          {{ t('sites.header.stop') }}
        </CommonButton>
      </template>
      <CommonButton
        v-else
        size="lg"
        class="px-6 text-base"
        :disabled-reason="startWhy"
        data-testid="sites.simple.start"
        @click="start"
      >
        <CommonSpinner v-if="busy" class="size-4" aria-hidden="true" />
        <Play v-else class="size-4" aria-hidden="true" />
        {{ t('sites.simple.start') }}
      </CommonButton>
    </div>
    <div class="flex flex-wrap items-center justify-center gap-2">
      <CommonChip v-if="site.url" mono>{{ site.url }}</CommonChip>
      <CommonButton
        variant="link"
        size="xs"
        class="text-text-2 h-auto p-0 text-xs"
        data-testid="sites.simple.details"
        @click="emit('details')"
        >{{ t('sites.simple.details') }}</CommonButton
      >
    </div>
  </section>
</template>

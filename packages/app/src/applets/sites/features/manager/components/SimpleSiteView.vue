<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { ExternalLink, Play, Square } from '@lucide/vue';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { openInBrowser } from '../composables/commands';
import { checkText, firstIssue, rungAction } from '../composables/health';
import { prepareAndStart } from '../composables/prepare';
import { actOnRung } from '../composables/rung';
import { isActive, stateTone } from '../composables/view';
import { useHealthStore } from '../stores/health';
import { useSitesStore } from '../stores/sites';

// Simple mode (local sites Phase 3 plan §3.6, sites.simpleMode): one Start button, the site's URL, and one plain
// sentence for the first failing rung with its action. Start walks the ladder's actions in order, each behind its usual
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
  () => busyWhy.value ?? (props.site.missing ? t('sites.header.missing', { path: props.site.rootPath }) : undefined),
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
  <section class="grid content-start gap-4 p-6" data-testid="sites.simple">
    <div class="flex items-center gap-2">
      <h2 class="text-title font-semibold">{{ site.name }}</h2>
      <StatusPill :tone="stateTone(state)" :label="t(`sites.state.${state}`)" />
    </div>
    <p
      v-if="site.runtime.suspended"
      class="text-text-2 text-sm"
      role="status"
      data-testid="sites.simple.suspended"
    >
      {{ t('sites.header.suspended') }}
    </p>
    <div class="flex flex-wrap items-center gap-2">
      <template v-if="running">
        <CommonButton v-if="site.url" data-testid="sites.simple.url" @click="openInBrowser(site)">
          <ExternalLink class="size-4" aria-hidden="true" />
          {{ site.url }}
        </CommonButton>
        <CommonButton variant="ghost" data-testid="sites.simple.stop" @click="sites.stop(site.id)">
          <Square class="size-4" aria-hidden="true" />
          {{ t('sites.header.stop') }}
        </CommonButton>
      </template>
      <CommonButton
        v-else
        :disabled="busy || site.missing"
        :title="startWhy"
        data-testid="sites.simple.start"
        @click="start"
      >
        <CommonSpinner v-if="busy" class="size-4" aria-hidden="true" />
        <Play v-else class="size-4" aria-hidden="true" />
        {{ t('sites.simple.start') }}
      </CommonButton>
      <CommonButton variant="link" data-testid="sites.simple.details" @click="emit('details')">{{
        t('sites.simple.details')
      }}</CommonButton>
    </div>
    <div v-if="issue" class="flex flex-wrap items-center gap-2 text-sm">
      <p
        :class="issue.state === 'problem' ? 'text-danger' : 'text-warning'"
        data-testid="sites.simple.problem"
      >
        {{ checkText((key, values) => t(key, values), issue) }}
      </p>
      <CommonButton
        v-if="action"
        size="sm"
        variant="outline"
        :disabled="busy"
        :title="busyWhy"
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
  </section>
</template>

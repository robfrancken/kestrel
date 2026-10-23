<script setup lang="ts">
import type { Site, SiteCheck } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { CircleAlert, CircleCheck, CircleX } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useManagerUiStore } from '../stores/ui';
import ProcessRow from './ProcessRow.vue';

// The Overview tab (local sites design §11.1, SITES-6): the processes with their state, command, port, uptime and
// restarts, then the checks that apply. A folder {brand} can't serve yet, with no process of the user's own either,
// says so instead of listing processes, and offers Add a process (§11.2).
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const ctx = useShell();
const ui = useManagerUiStore();
const checks = shallowRef<SiteCheck[]>([]);

// Again whenever the site's state changes: ports move, a started site's URL can now differ from APP_URL.
watch(
  () => [props.site.id, props.site.runtime.state, props.site.url] as const,
  async ([siteId]) => {
    const found = await ctx.core.sites.checks({ siteId }).catch(() => null);
    if (found && siteId === props.site.id) checks.value = found;
  },
  { immediate: true },
);

const shownChecks = computed(() => checks.value.filter((check) => check.state !== 'skipped'));
const checkId = (check: SiteCheck): string =>
  check.process === null ? `sites.checks.${check.id}` : `sites.checks.${check.id}.${check.process}`;

/** A check's sentence: the problem's own when it names one, else the check's for its state. */
function checkText(check: SiteCheck): string {
  const values = { ...check.values, process: check.process ?? '' };
  if (check.state === 'problem' && check.problem !== null) return t(`sites.problem.${check.problem}`, values);
  const plain = (check.id === 'php' || check.id === 'node') && !check.values['constraint'] ? 'Plain' : '';
  return t(`sites.check.${check.id}.${check.state}${plain}`, values);
}

const ICON = { ok: CircleCheck, warning: CircleAlert, problem: CircleX } as const;
const ICON_CLASS = { ok: 'text-success', warning: 'text-warning', problem: 'text-danger' } as const;
</script>

<template>
  <div class="grid content-start gap-5 px-4 py-3" data-testid="sites.overview">
    <div
      v-if="site.kind === 'unknown' && site.processes.length === 0"
      class="grid justify-items-start gap-2"
      data-testid="sites.empty.unknown"
    >
      <p class="text-text-2 text-sm">{{ t('sites.empty.unknown') }}</p>
      <CommonButton size="sm" data-testid="sites.empty.addProcess" @click="ui.addProcess(site.id)">{{
        t('sites.process.addTitle')
      }}</CommonButton>
    </div>
    <section v-else class="grid gap-1" :aria-label="t('sites.overview.processes')">
      <h3 class="text-text-3 text-caption font-medium tracking-wide uppercase">
        {{ t('sites.overview.processes') }}
      </h3>
      <ul class="divide-line-faint grid divide-y">
        <ProcessRow v-for="process in site.processes" :key="process.key" :site="site" :process="process" />
      </ul>
    </section>
    <section v-if="shownChecks.length > 0" class="grid gap-1" :aria-label="t('sites.overview.checks')">
      <h3 class="text-text-3 text-caption font-medium tracking-wide uppercase">
        {{ t('sites.overview.checks') }}
      </h3>
      <ul class="grid gap-1 text-xs">
        <li
          v-for="check in shownChecks"
          :key="checkId(check)"
          class="flex items-start gap-2"
          :data-state="check.state"
          :data-testid="checkId(check)"
        >
          <component
            :is="ICON[check.state as keyof typeof ICON]"
            class="mt-px size-3.5 shrink-0"
            :class="ICON_CLASS[check.state as keyof typeof ICON_CLASS]"
            aria-hidden="true"
          />
          <span class="sr-only">{{ t(`sites.check.mark.${check.state}`) }}</span>
          <span class="text-text-2 min-w-0 break-words">{{ checkText(check) }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>

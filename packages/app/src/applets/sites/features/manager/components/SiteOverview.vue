<script setup lang="ts">
import type { Project, Site } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { copyUrl } from '../composables/commands';
import { checksPassing, shownChecks } from '../composables/health';
import { useHealthStore } from '../stores/health';
import { useManagerUiStore } from '../stores/ui';
import ProcessRow from './ProcessRow.vue';
import SiteHealth from './SiteHealth.vue';
import SiteUses from './SiteUses.vue';

// The site page's body (local sites design §11.1, SITES-6, SITES-13; UI-6 board "OutSite"): "What's running", the
// processes in words; "What it uses"; and one quiet footer line: PHP and Node, the kind, the environment, the direct
// loopback address (click to copy, §7.2), "N checks pass", which shows the health ladder, and "Logs, requests and
// details", which opens the site's tabs. A folder {brand} can't serve yet, with no process of the user's own either,
// says so instead of listing processes, and offers Add a process (§11.2).
const props = defineProps<{ site: Site; project: Project | null }>();
const { t } = useI18n();
const ui = useManagerUiStore();
const health = useHealthStore();
const showChecks = shallowRef(false);

const php = computed(() => props.site.php.runtime);
const usesPhp = computed(() => props.site.kind === 'laravel' || props.site.kind === 'php');
const node = computed(() => props.site.node?.runtime ?? null);
const environment = computed(
  () => props.project?.environments.find((env) => env.key === props.site.environmentKey) ?? null,
);
const direct = computed(() =>
  props.site.directUrl !== null && props.site.directUrl !== props.site.url ? props.site.directUrl : null,
);
const passing = computed(() =>
  health.siteId === props.site.id ? checksPassing(shownChecks(health.checks, props.site.kind)) : null,
);
const passingText = computed(() => {
  const count = passing.value;
  if (count === null || count.total === 0) return null;
  return count.ok === count.total
    ? t('sites.overview.checksPass', { n: count.total }, count.total)
    : t('sites.overview.checksSome', { ok: count.ok, total: count.total });
});

const LINK =
  'focus-visible:ring-ring text-text-2 decoration-text-3 hover:text-text rounded-sm underline underline-offset-3 outline-none focus-visible:ring-2';
</script>

<template>
  <div class="grid content-start gap-8" data-testid="sites.overview">
    <div
      v-if="site.kind === 'unknown' && site.processes.length === 0"
      class="grid justify-items-start gap-2"
      data-testid="sites.empty.unknown"
    >
      <p class="text-text-2">{{ t('sites.empty.unknown') }}</p>
      <CommonButton size="sm" data-testid="sites.empty.addProcess" @click="ui.addProcess(site.id)">{{
        t('sites.process.addTitle')
      }}</CommonButton>
    </div>
    <section v-else aria-labelledby="sites-running">
      <h2 id="sites-running" class="text-text-3 mb-1.5 text-[13px] font-medium">
        {{ t('sites.overview.processes') }}
      </h2>
      <ul class="grid">
        <ProcessRow v-for="process in site.processes" :key="process.key" :site="site" :process="process" />
      </ul>
    </section>

    <SiteUses :site="site" />

    <div class="grid gap-3">
      <p
        class="text-text-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px]"
        data-testid="sites.overview.footer"
      >
        <template v-if="usesPhp">
          <span data-testid="sites.header.php">{{
            php
              ? t('sites.header.php', { version: php.version, source: t(`sites.source.${php.source}`) })
              : t('sites.header.noPhp')
          }}</span>
          <span aria-hidden="true">{{ t('sites.header.separator') }}</span>
        </template>
        <template v-if="node">
          <span data-testid="sites.overview.node">{{
            t('sites.overview.node', { version: node.version })
          }}</span>
          <span aria-hidden="true">{{ t('sites.header.separator') }}</span>
        </template>
        <span data-testid="sites.header.kind">{{ t(`sites.kind.${site.kind}`) }}</span>
        <EnvironmentBadge
          v-if="environment"
          class="ml-0.5"
          :environment="environment.tag"
          :label="environment.name"
          data-testid="sites.header.environment"
        />
        <template v-if="direct">
          <span aria-hidden="true">{{ t('sites.header.separator') }}</span>
          <button
            type="button"
            class="focus-visible:ring-ring rounded-sm font-mono outline-none hover:underline focus-visible:ring-2"
            :title="t('sites.header.copyUrl', { url: direct })"
            data-testid="sites.header.directUrl"
            @click="copyUrl(direct)"
          >
            {{ direct }}
          </button>
        </template>
        <template v-if="passingText">
          <span aria-hidden="true">{{ t('sites.header.separator') }}</span>
          <button
            type="button"
            :class="LINK"
            :aria-expanded="showChecks"
            aria-controls="sites-checks"
            data-testid="sites.overview.checks"
            @click="showChecks = !showChecks"
          >
            {{ passingText }}
          </button>
        </template>
        <span aria-hidden="true">{{ t('sites.header.separator') }}</span>
        <button type="button" :class="LINK" data-testid="sites.overview.details" @click="ui.tab = 'logs'">
          {{ t('sites.overview.details') }}
        </button>
      </p>
      <div v-if="showChecks" id="sites-checks">
        <SiteHealth :site="site" />
      </div>
    </div>
  </div>
</template>

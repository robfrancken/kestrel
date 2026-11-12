<script setup lang="ts">
import type { Project, Site } from '@suite/contracts';
import {
  Database,
  ExternalLink,
  GitBranch,
  GitCompare,
  Play,
  RotateCw,
  Share2,
  Square,
  SquareTerminal,
} from '@lucide/vue';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { useShell } from '#app/shell/use-shell';
import { available, openInBrowser, runBranchOf, runHandoff, tinkerOf } from '../composables/commands';
import { openDatabaseHandoff } from '../composables/handoffs';
import { shareActive } from '../composables/shares';
import { hostsMissing } from '../composables/system';
import { isActive, isStarting, primaryAction, stateTone } from '../composables/view';
import { useParityStore } from '../stores/parity';
import { useSharesStore } from '../stores/shares';
import { useSitesStore } from '../stores/sites';
import { useSystemStore } from '../stores/system';
import AlsoServedBy from './AlsoServedBy.vue';
import SharePill from './SharePill.vue';

// The shown site's header (local sites design §11.1): name, state pill, URL and the direct loopback URL beside it
// (click to copy; §7.2), PHP, kind and environment; exactly one primary button, Start site when nothing serves and
// Open in browser once it does, then Restart and Stop; for a Project's main site, Run branch… (Phase 2); and the
// hand-offs (§4.6), Open database and Tinker here, each shown only while its applet's command exists. Phase 3 plan
// §3.2.2: where `.test` names go through the hosts file, a main site the block lacks offers Update hosts file, which
// opens that change's preview; it never asks by itself. Phase 3 plan §3.4: Share… while the site serves, and the
// shared pill while a share is on.
const props = defineProps<{ site: Site; project: Project | null }>();
const { t } = useI18n();
const ctx = useShell();
const store = useSitesStore();
const system = useSystemStore();
const shares = useSharesStore();
const parity = useParityStore();
/** Phase 3 plan §3.5: a main site compares with its Project's production environment, else its first one not local. */
const compareWith = computed(() => {
  if (props.site.branch !== null || props.project === null) return null;
  const others = props.project.environments.filter((env) => env.tag !== 'local');
  return (others.find((env) => env.tag === 'production') ?? others[0])?.key ?? null;
});
function compare(): void {
  if (props.project === null || compareWith.value === null) return;
  parity.open({ projectId: props.project.id, environmentKey: compareWith.value, siteId: props.site.id });
}
const live = computed(() => (shareActive(props.site.share) ? props.site.share : null));
const missingName = computed(() =>
  hostsMissing(
    props.site,
    system.changes.find((change) => change.kind === 'testNames'),
  ),
);

const state = computed(() => props.site.runtime.state);
const primary = computed(() => primaryAction(props.site));
const environment = computed(
  () => props.project?.environments.find((env) => env.key === props.site.environmentKey) ?? null,
);
const php = computed(() => props.site.php.runtime);
const usesPhp = computed(() => props.site.kind === 'laravel' || props.site.kind === 'php');
const exists = (id: string): boolean => ctx.commands.exists(id);
const openDatabase = computed(() => available(openDatabaseHandoff(props.site), exists));
const tinker = computed(() => available(tinkerOf(props.site), exists));

async function copyUrl(url: string): Promise<void> {
  await ctx.platform.clipboard.writeText(url);
  ctx.toasts.show({ kind: 'success', title: t('sites.header.urlCopied') });
}
</script>

<template>
  <header class="border-line grid shrink-0 gap-1 border-b px-4 py-3" data-testid="sites.header">
    <div class="flex min-w-0 items-center gap-2">
      <h2 class="text-title min-w-0 truncate font-semibold" data-testid="sites.header.name">
        {{ site.name }}
      </h2>
      <StatusPill
        :tone="stateTone(state)"
        :label="t(`sites.state.${state}`)"
        data-testid="sites.header.state"
      />
      <CommonSpinner v-if="isStarting(state)" class="text-text-3 size-3.5" aria-hidden="true" />
      <SharePill v-if="live" :site="site" :share="live" />
      <div class="ml-auto flex shrink-0 items-center gap-1.5">
        <CommonButton
          v-if="primary === 'open'"
          size="sm"
          data-testid="sites.header.open"
          @click="openInBrowser(site)"
        >
          <ExternalLink class="size-3.5" aria-hidden="true" />
          {{ t('sites.header.open') }}
          <ShortcutHint command-id="sites.openInBrowser" class="ml-1" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          v-else-if="primary === 'start'"
          size="sm"
          :disabled-reason="site.missing ? t('sites.header.missing', { path: site.rootPath }) : undefined"
          data-testid="sites.header.start"
          @click="store.start(site.id)"
        >
          <Play class="size-3.5" aria-hidden="true" />
          {{ t('sites.header.start') }}
          <!-- A partial site with no URL shows Start too, but its shortcut stops it. -->
          <ShortcutHint v-if="!isActive(state)" command-id="sites.toggle" class="ml-1" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          v-if="state === 'running' || state === 'partial'"
          size="sm"
          variant="ghost"
          data-testid="sites.header.restart"
          @click="store.restart(site.id)"
        >
          <RotateCw class="size-3.5" aria-hidden="true" />
          {{ t('sites.header.restart') }}
          <ShortcutHint command-id="sites.restart" class="ml-1" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          v-if="isActive(state)"
          size="sm"
          variant="ghost"
          :disabled-reason="state === 'stopping' ? t('sites.header.why.stopping') : undefined"
          data-testid="sites.header.stop"
          @click="store.stop(site.id)"
        >
          <Square class="size-3.5" aria-hidden="true" />
          {{ t('sites.header.stop') }}
          <ShortcutHint command-id="sites.toggle" class="ml-1" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          v-if="!live && state === 'running' && site.directUrl !== null"
          size="sm"
          variant="ghost"
          data-testid="sites.header.share"
          @click="shares.open(site.id, false)"
        >
          <Share2 class="size-3.5" aria-hidden="true" />
          {{ t('sites.header.share') }}
        </CommonButton>
        <CommonButton
          v-if="compareWith !== null"
          size="sm"
          variant="ghost"
          data-testid="sites.header.compare"
          @click="compare"
        >
          <GitCompare class="size-3.5" aria-hidden="true" />
          {{ t('sites.header.compare') }}
        </CommonButton>
        <CommonButton
          v-if="site.branch === null && site.projectId !== null"
          size="sm"
          variant="ghost"
          data-testid="sites.header.runBranch"
          @click="runBranchOf(site)"
        >
          <GitBranch class="size-3.5" aria-hidden="true" />
          {{ t('sites.header.runBranch') }}
        </CommonButton>
      </div>
    </div>
    <div class="text-text-2 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
      <template v-if="site.url">
        <button
          type="button"
          class="focus-visible:ring-ring rounded-sm font-mono outline-none hover:underline focus-visible:ring-2"
          :title="t('sites.header.copyUrl', { url: site.url })"
          data-testid="sites.header.url"
          @click="copyUrl(site.url)"
        >
          {{ site.url }}
        </button>
        <span class="text-text-3" aria-hidden="true">{{ t('sites.header.separator') }}</span>
      </template>
      <template v-if="site.directUrl && site.directUrl !== site.url">
        <button
          type="button"
          class="focus-visible:ring-ring text-text-3 rounded-sm font-mono outline-none hover:underline focus-visible:ring-2"
          :title="t('sites.header.copyUrl', { url: site.directUrl })"
          data-testid="sites.header.directUrl"
          @click="copyUrl(site.directUrl)"
        >
          {{ site.directUrl }}
        </button>
        <span class="text-text-3" aria-hidden="true">{{ t('sites.header.separator') }}</span>
      </template>
      <template v-if="usesPhp">
        <span data-testid="sites.header.php">{{
          php
            ? t('sites.header.php', { version: php.version, source: t(`sites.source.${php.source}`) })
            : t('sites.header.noPhp')
        }}</span>
        <span class="text-text-3" aria-hidden="true">{{ t('sites.header.separator') }}</span>
      </template>
      <span data-testid="sites.header.kind">{{ t(`sites.kind.${site.kind}`) }}</span>
      <EnvironmentBadge
        v-if="environment"
        class="ml-1"
        :environment="environment.tag"
        :label="environment.name"
        data-testid="sites.header.environment"
      />
      <span v-if="openDatabase || tinker" class="ml-auto flex shrink-0 items-center gap-1">
        <CommonButton
          v-if="openDatabase"
          size="xs"
          variant="ghost"
          data-testid="sites.header.openDatabase"
          @click="runHandoff(openDatabase)"
        >
          <Database class="size-3" aria-hidden="true" />
          {{ t('sites.header.openDatabase') }}
        </CommonButton>
        <CommonButton
          v-if="tinker"
          size="xs"
          variant="ghost"
          data-testid="sites.header.tinker"
          @click="runHandoff(tinker)"
        >
          <SquareTerminal class="size-3" aria-hidden="true" />
          {{ t('sites.header.tinker') }}
        </CommonButton>
      </span>
    </div>
    <AlsoServedBy :site="site" />
    <p
      v-if="site.runtime.suspended"
      class="text-text-2 text-xs"
      role="status"
      data-testid="sites.header.suspended"
    >
      {{ t('sites.header.suspended') }}
    </p>
    <p v-if="site.missing" class="text-danger text-xs" role="alert" data-testid="sites.header.missing">
      {{ t('sites.header.missing', { path: site.rootPath }) }}
    </p>
    <p v-if="missingName" class="text-text-2 flex flex-wrap items-center gap-2 text-xs" role="status">
      {{ t('sites.header.hostsMissing', { name: missingName }) }}
      <CommonButton
        size="sm"
        variant="outline"
        data-testid="sites.header.hostsMissing"
        @click="system.ask('testNames', false)"
        >{{ t('sites.header.updateHosts') }}</CommonButton
      >
    </p>
  </header>
</template>

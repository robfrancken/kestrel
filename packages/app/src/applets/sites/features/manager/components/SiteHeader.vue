<script setup lang="ts">
import type { Project, Site } from '@suite/contracts';
import { Copy, Globe } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonDropdownMenuItem,
  CommonIconTile,
  CommonPageHeader,
} from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShell } from '#app/shell/use-shell';
import {
  available,
  copyUrl,
  openInBrowser,
  runBranchOf,
  runHandoff,
  tinkerOf,
} from '../composables/commands';
import { connectionFromEnvHandoff } from '../composables/handoffs';
import { shareActive } from '../composables/shares';
import { isActive, primaryAction, stateTone } from '../composables/view';
import { useHealthStore } from '../stores/health';
import { useManagedStore } from '../stores/managed';
import { useParityStore } from '../stores/parity';
import { useSharesStore } from '../stores/shares';
import { useImageRunStore } from '../stores/image-run';
import { servingOf, useSitesStore } from '../stores/sites';
import SharePill from './SharePill.vue';

// The shown site's header (local sites design §11.1; UI design pass, board OutSite v2): a sites tile, the name, then its
// state as a badge, its address (copied on click) with the shared pill while a share is on, and its facts as chips:
// PHP and Node, the kind (but for a plain PHP site, whose PHP chip says it), and its environment's badge. On the right, Stop or Start beside exactly one primary button
// (Start site when nothing serves, Open in browser once it does), and a ··· menu with Restart, Share… (while it serves,
// Phase 3 plan §3.4), Compare with the server… (§3.5), Run a branch… (a Project's main site, Phase 2), Tinker in the
// code applet (§4.6, while its command exists) and Open the folder. A site suspended while idle says so under its
// state. The other tools serving the folder, and the page's one notice, open the Overview (UI polish 2026-12-24).
// The header reads the site's health ladder, again as any process moves or a fix's task ends, on every tab: the
// notice, "N checks pass" and the hand-off below draw from it.
const props = defineProps<{ site: Site; project: Project | null }>();
const { t } = useI18n();
const ctx = useShell();
const health = useHealthStore();
const managed = useManagedStore();
// A folder found gone (or back) reads the ladder again, so its folder rung says so (hunt 7 S7).
watch(
  () => [props.site.id, servingOf(props.site.runtime), props.site.url, props.site.missing] as const,
  ([siteId]) => void health.load(siteId),
  { immediate: true },
);
watch(
  () => managed.finished,
  () => void health.load(props.site.id),
);
const store = useSitesStore();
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

const state = computed(() => props.site.runtime.state);
const php = computed(() => props.site.php.runtime);
const usesPhp = computed(() => props.site.kind === 'laravel' || props.site.kind === 'php');
const node = computed(() => props.site.node?.runtime ?? null);
const environment = computed(
  () => props.project?.environments.find((env) => env.key === props.site.environmentKey) ?? null,
);
const primary = computed(() => primaryAction(props.site));
/** An image site (the review of #880) runs its container: Run again plans it anew, as the first run did. */
const image = computed(() => props.site.image);
const canShare = computed(
  () => !live.value && state.value === 'running' && props.site.directUrl !== null && image.value === null,
);
const canRunBranch = computed(
  () => props.site.branch === null && props.site.projectId !== null && image.value === null,
);
const runAgain = (): void => useImageRunStore().runAgain(props.site);
const tinker = computed(() => available(tinkerOf(props.site), (id) => ctx.commands.exists(id)));
/** The site's `.env` is there, as its ladder (read above, on every tab) says: the hand-off reads it (hunt 7 S6). */
const hasEnv = computed(
  () =>
    health.siteId === props.site.id &&
    health.checks.some((check) => check.id === 'env' && check.state === 'ok'),
);
const fromEnv = computed(() =>
  props.site.missing || !hasEnv.value
    ? null
    : available(connectionFromEnvHandoff(props.site), (id) => ctx.commands.exists(id)),
);
</script>

<template>
  <!-- One column the page's width (the hunt of 2026-11-19): a long name truncates instead of pushing the actions out. -->
  <div class="grid grid-cols-1 gap-4">
    <CommonPageHeader :menu-label="t('sites.header.more', { name: site.name })" data-testid="sites.header">
      <template #lead>
        <CommonIconTile :size="44"><Globe aria-hidden="true" /></CommonIconTile>
      </template>
      <template #title>
        <span
          class="block truncate text-[calc(var(--suite-ui-font-size)*22/14)]"
          :title="site.name"
          data-testid="sites.header.name"
          >{{ site.name }}</span
        >
      </template>
      <template #status>
        <div class="mt-1 flex min-w-0 flex-wrap items-center gap-2">
          <CommonBadge :tone="stateTone(state)" data-testid="sites.header.state">{{
            t(`sites.state.${state}`)
          }}</CommonBadge>
          <button
            v-if="site.url"
            type="button"
            class="focus-visible:ring-ring text-text decoration-text/25 hover:decoration-text inline-flex items-center gap-1 rounded-sm text-xs underline underline-offset-3 outline-none focus-visible:ring-2"
            :title="t('sites.header.copyUrl', { url: site.url })"
            data-testid="sites.header.url"
            @click="copyUrl(site.url)"
          >
            {{ site.url }}<Copy class="text-text-3 size-3" aria-hidden="true" />
          </button>
          <SharePill v-if="live" :site="site" :share="live" />
          <CommonChip v-if="usesPhp" data-testid="sites.header.php">{{
            php
              ? t('sites.header.php', { version: php.version, source: t(`sites.source.${php.source}`) })
              : t('sites.header.noPhp')
          }}</CommonChip>
          <CommonChip v-if="node" data-testid="sites.overview.node">{{
            t('sites.overview.node', { version: node.version })
          }}</CommonChip>
          <!-- One chip per fact (hunt 7): a plain PHP site's kind is its PHP chip's "PHP". -->
          <CommonChip v-if="site.kind !== 'php'" data-testid="sites.header.kind">{{
            t(`sites.kind.${site.kind}`)
          }}</CommonChip>
          <EnvironmentBadge
            v-if="environment"
            :environment="environment.tag"
            :label="environment.name"
            data-testid="sites.header.environment"
          />
        </div>
        <p
          v-if="site.runtime.suspended"
          class="text-text-3 mt-1 text-xs"
          data-testid="sites.header.suspended"
        >
          {{ t('sites.header.suspended') }}
        </p>
      </template>
      <template #actions>
        <CommonButton
          v-if="isActive(state) && !image"
          variant="secondary"
          :disabled-reason="state === 'stopping' ? t('sites.header.why.stopping') : undefined"
          data-testid="sites.header.stop"
          @click="store.stop(site.id)"
        >
          {{ t('sites.header.stop') }}
          <ShortcutHint command-id="sites.toggle" class="ml-1" aria-hidden="true" />
        </CommonButton>
        <CommonButton v-if="primary === 'open'" data-testid="sites.header.open" @click="openInBrowser(site)">
          {{ t('sites.header.open') }}
          <ShortcutHint command-id="sites.openInBrowser" class="ml-1" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          v-else-if="primary === 'start' && !image"
          :disabled-reason="site.missing ? t('sites.header.missing', { path: site.rootPath }) : undefined"
          data-testid="sites.header.start"
          @click="store.start(site.id)"
        >
          {{ t('sites.header.start') }}
          <!-- A partial site with no URL shows Start too, but its shortcut stops it. -->
          <ShortcutHint v-if="!isActive(state)" command-id="sites.toggle" class="ml-1" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          v-else-if="image && state !== 'running'"
          data-testid="sites.header.runImage"
          @click="runAgain"
        >
          {{ t('sites.header.runImage') }}
        </CommonButton>
      </template>
      <template #menu>
        <CommonDropdownMenuItem
          v-if="(state === 'running' || state === 'partial') && !image"
          data-testid="sites.header.restart"
          @select="store.restart(site.id)"
        >
          {{ t('sites.header.restart') }}
          <ShortcutHint command-id="sites.restart" class="ml-auto" aria-hidden="true" />
        </CommonDropdownMenuItem>
        <CommonDropdownMenuItem
          v-if="canShare"
          data-testid="sites.header.share"
          @select="shares.open(site.id, false)"
          >{{ t('sites.header.share') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          v-if="compareWith !== null && !image"
          data-testid="sites.header.compare"
          @select="compare"
          >{{ t('sites.header.compare') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          v-if="canRunBranch"
          data-testid="sites.header.runBranch"
          @select="runBranchOf(site)"
          >{{ t('sites.header.runBranch') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          v-if="tinker && !image"
          data-testid="sites.header.tinker"
          @select="runHandoff(tinker)"
          >{{ t('sites.header.tinker') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          v-if="fromEnv && !image"
          data-testid="sites.header.connectionFromEnv"
          @select="runHandoff(fromEnv)"
          >{{ t('sites.header.connectionFromEnv') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          v-if="!image"
          :disabled="site.missing"
          data-testid="sites.header.openFolder"
          @select="ctx.platform.showItemInFolder(site.rootPath)"
          >{{ t('sites.header.openFolder') }}</CommonDropdownMenuItem
        >
      </template>
    </CommonPageHeader>
  </div>
</template>

<script setup lang="ts">
import type { Project, Site } from '@suite/contracts';
import { CommonButton, CommonDropdownMenuItem, CommonPageHeader, CommonStatusLine } from '@suite/ui-kit';
import { computed } from 'vue';
import { I18nT, useI18n } from 'vue-i18n';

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
import { shareActive } from '../composables/shares';
import { isActive, primaryAction, stateTone } from '../composables/view';
import { useParityStore } from '../stores/parity';
import { useSharesStore } from '../stores/shares';
import { useSitesStore } from '../stores/sites';
import AlsoServedBy from './AlsoServedBy.vue';
import SharePill from './SharePill.vue';
import SiteNotice from './SiteNotice.vue';

// The shown site's header (local sites design §11.1; UI design pass, UI-6 board "OutSite"): the name, one sentence of
// state ("Running at shop.localhost:8180", the address copied on click) with the shared pill while a share is on,
// Stop or Start beside exactly one primary button (Start site when nothing serves, Open in browser once it does),
// and a ··· menu with Restart, Share… (while it serves, Phase 3 plan §3.4), Compare with the server… (§3.5), Run a
// branch… (a Project's main site, Phase 2), Tinker in the code applet (§4.6, while its command exists) and Open the
// folder. A site suspended while idle says so under its state. Under the header, the other tools serving the folder,
// and the page's one notice. `back` shows "← name" above the title
// on the details view.
const props = defineProps<{ site: Site; project: Project | null; back?: boolean }>();
const emit = defineEmits<{ back: [] }>();
const { t } = useI18n();
const ctx = useShell();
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
const primary = computed(() => primaryAction(props.site));
const canShare = computed(() => !live.value && state.value === 'running' && props.site.directUrl !== null);
const canRunBranch = computed(() => props.site.branch === null && props.site.projectId !== null);
const tinker = computed(() => available(tinkerOf(props.site), (id) => ctx.commands.exists(id)));
</script>

<template>
  <div class="grid gap-4">
    <CommonPageHeader :menu-label="t('sites.header.more', { name: site.name })" data-testid="sites.header">
      <template v-if="back" #breadcrumb>
        <button
          type="button"
          class="focus-visible:ring-ring rounded-sm outline-none hover:underline focus-visible:ring-2"
          data-testid="sites.tabs.overview"
          @click="emit('back')"
        >
          {{ t('sites.overview.back', { name: site.name }) }}
        </button>
      </template>
      <template #title>
        <span class="block truncate" data-testid="sites.header.name">{{ site.name }}</span>
      </template>
      <template #status>
        <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <CommonStatusLine :tone="stateTone(state)" class="text-[calc(var(--suite-ui-font-size)*15/14)]">
            <I18nT v-if="site.url" keypath="sites.header.status.at" tag="span" scope="global">
              <template #state>
                <span data-testid="sites.header.state">{{ t(`sites.state.${state}`) }}</span>
              </template>
              <template #url>
                <button
                  type="button"
                  class="focus-visible:ring-ring text-text decoration-text/25 hover:decoration-text rounded-sm underline underline-offset-3 outline-none focus-visible:ring-2"
                  :title="t('sites.header.copyUrl', { url: site.url })"
                  data-testid="sites.header.url"
                  @click="copyUrl(site.url)"
                >
                  {{ site.url }}
                </button>
              </template>
            </I18nT>
            <span v-else data-testid="sites.header.state">{{ t(`sites.state.${state}`) }}</span>
          </CommonStatusLine>
          <SharePill v-if="live" :site="site" :share="live" />
        </div>
        <p
          v-if="site.runtime.suspended"
          class="text-text-3 mt-1 text-sm"
          data-testid="sites.header.suspended"
        >
          {{ t('sites.header.suspended') }}
        </p>
      </template>
      <template #actions>
        <CommonButton
          v-if="isActive(state)"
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
          v-else-if="primary === 'start'"
          :disabled-reason="site.missing ? t('sites.header.missing', { path: site.rootPath }) : undefined"
          data-testid="sites.header.start"
          @click="store.start(site.id)"
        >
          {{ t('sites.header.start') }}
          <!-- A partial site with no URL shows Start too, but its shortcut stops it. -->
          <ShortcutHint v-if="!isActive(state)" command-id="sites.toggle" class="ml-1" aria-hidden="true" />
        </CommonButton>
      </template>
      <template #menu>
        <CommonDropdownMenuItem
          v-if="state === 'running' || state === 'partial'"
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
          v-if="compareWith !== null"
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
          v-if="tinker"
          data-testid="sites.header.tinker"
          @select="runHandoff(tinker)"
          >{{ t('sites.header.tinker') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          :disabled="site.missing"
          data-testid="sites.header.openFolder"
          @select="ctx.platform.showItemInFolder(site.rootPath)"
          >{{ t('sites.header.openFolder') }}</CommonDropdownMenuItem
        >
      </template>
    </CommonPageHeader>
    <AlsoServedBy :site="site" />
    <SiteNotice :site="site" />
  </div>
</template>

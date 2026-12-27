<script setup lang="ts">
import { appletName } from '@suite/brand';
import { CommonBadge, CommonButton, CommonEmptyState } from '@suite/ui-kit';
import { Database, Plus } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { foundApps, useDetectedApps } from '#app/shared/composables/detected-apps';
import { useShell } from '#app/shell/use-shell';
import { useConnectionsUiStore } from '#app/applets/database/features/connections/stores/ui';
import ProposalNotices from './ProposalNotices.vue';

// The first run, with no connections yet (UI-12 item 3, board PatEmpty v2): the applet's tile and name, "No databases
// yet", and one main action, Add a database, which opens the form (its engine cards and URL paste are there); when the
// import feature found other apps' connections, a badge with how many and where, and "Bring them in". A connection a
// coding agent proposed shows above it (2.84.0).
const ctx = useShell();
const { t, locale } = useI18n();
const ui = useConnectionsUiStore();
const apps = useDetectedApps(ctx);
const found = computed(() => foundApps(apps.value, locale.value));
const canImport = computed(
  () => found.value.sources.length > 0 && ctx.commands.exists('connections.importExternal'),
);

function bringThemIn(): void {
  void ctx.commands.execute('connections.importExternal', found.value.importArgs).catch(() => undefined);
}
</script>

<template>
  <div class="page-panel flex flex-col gap-5 self-start pt-16 pb-8" data-testid="connections.firstRun">
    <ProposalNotices />
    <CommonEmptyState
      :title="t('connections.firstRun.title')"
      :eyebrow="appletName('database')"
      align="start"
    >
      <template #icon><Database aria-hidden="true" /></template>
      <template #actions>
        <CommonButton data-testid="connections.firstRun.add" @click="ui.openForm({ connectionId: null })">
          <Plus aria-hidden="true" />{{ t('connections.firstRun.add') }}
        </CommonButton>
      </template>
      <template v-if="canImport" #footnote>
        <span class="inline-flex flex-wrap items-center gap-2">
          <CommonBadge tone="info" data-testid="connections.firstRun.found">{{
            t('connections.firstRun.found', { count: found.count, apps: found.names }, found.count)
          }}</CommonBadge>
          <CommonButton
            variant="link"
            class="h-auto p-0 text-xs"
            data-testid="connections.firstRun.import"
            @click="bringThemIn"
            >{{ t('connections.firstRun.bringIn') }}</CommonButton
          >
        </span>
      </template>
    </CommonEmptyState>
  </div>
</template>

<script setup lang="ts">
import { Ban, Download, ExternalLink, Globe, RefreshCw } from '@lucide/vue';
import type { LedgerEntry } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonIconTile,
  CommonListCard,
  CommonListRow,
  CommonStatTile,
} from '@suite/ui-kit';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { formatDateTime } from '#app/shared/dates';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useCore, useShell, useShellInternal } from '#app/shell/use-shell';
import { hostPort, ownerLink, ownerOf, useLedger } from '../composables/ledger';

// Settings → Network (suite principles §3.4): every host {brand} reached or tried to, grouped by applet, with what
// configured it and whether it's allowed now. Open jumps to the owner; Export writes the ledger as JSON for an audit.
// Settings v2 (board SetNetwork): two stat tiles (hosts this week, blocked), then each applet's hosts as a list card,
// a row each with the applet's tile, the host in mono, why and who, when, and its state; a row with blocked attempts
// is tinted amber with a Blocked badge.

const shell = useShell();
const { registry } = useShellInternal();
const core = useCore();
const i18n = useI18n();
const { t } = i18n;
const { rows, groups, loading, error, refresh } = useLedger(core);

onMounted(() => void refresh());
const now = useNow();

const WEEK = 7 * 86_400_000;
/** Hosts reached in the last seven days. */
const thisWeek = computed(
  () => rows.value.filter((row) => now.value.getTime() - Date.parse(row.lastUsed) < WEEK).length,
);
/** Hosts with blocked attempts, and how many attempts in all. */
const blocked = computed(() => rows.value.filter((row) => row.blocked > 0));
const blockedTimes = computed(() => blocked.value.reduce((sum, row) => sum + row.blocked, 0));
const age = (iso: string): string =>
  homeAge(iso, now.value, 'short', {
    now: t('shell.home.age.now'),
    yesterday: t('shell.home.age.yesterday'),
  });
/** The applet's own tile for an applet's group; the suite's is grey. */
const appletOf = (groupId: string) => registry.applets.find((applet) => applet.id === groupId) ?? null;

const reasonLabel = (reason: string): string =>
  i18n.te(`network.reason.${reason}`) ? t(`network.reason.${reason}`) : reason;

const ownerLabel = (row: LedgerEntry): string => {
  const { key, name } = ownerOf(row);
  return t(`network.owner.${key}`, { name: name ?? '' });
};

const rowKey = (row: LedgerEntry): string =>
  JSON.stringify([row.host, row.port, row.protocol, row.applet, row.source]);

/** The owner's view, when this app has it: a command that exists, a settings section that's registered. */
function linkFor(row: LedgerEntry): { command: string; args: unknown } | null {
  const link = ownerLink(row);
  if (!link || !shell.commands.exists(link.command)) return null;
  const section = (link.args as { section?: unknown }).section;
  if (typeof section === 'string' && !registry.settingsSections.some((s) => s.id === section)) return null;
  return link;
}

function open(row: LedgerEntry): void {
  const link = linkFor(row);
  if (link) void shell.commands.execute(link.command, link.args);
}

const FILE = 'network-ledger.json';

// Without native dialogs (browser mock mode) a file is named by typing its path.
async function pickPath(): Promise<string | null> {
  if (shell.platform.isElectron)
    return shell.platform.saveFile({
      title: t('network.exportTitle'),
      defaultPath: FILE,
      filters: [{ name: t('network.exportFilter'), extensions: ['json'] }],
      // The core writes only the path picked here (ROB-99).
      grant: true,
    });
  return shell.dialogs.prompt({
    title: t('network.exportTitle'),
    label: t('network.exportPath'),
    initial: FILE,
    confirmLabel: t('network.exportConfirm'),
  });
}

async function exportLedger(): Promise<void> {
  const filePath = await pickPath();
  if (!filePath) return;
  try {
    const { count } = await core.egress.export({ filePath });
    shell.toasts.show({ kind: 'success', title: t('network.exported', { count }) });
  } catch (cause) {
    shell.toasts.show({
      kind: 'error',
      title: t('network.exportFailed'),
      ...(cause instanceof Error ? { reason: errorText(cause, shell.i18n) } : {}),
    });
  }
}
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="network.section">
    <div class="flex flex-wrap gap-3">
      <CommonStatTile
        class="min-w-[200px] flex-1"
        :value="thisWeek"
        :label="t('network.stat.hostsThisWeek')"
        tone="info"
        data-testid="network.stat.hosts"
      >
        <template #icon><Globe aria-hidden="true" /></template>
      </CommonStatTile>
      <CommonStatTile
        class="min-w-[200px] flex-1"
        :value="blocked.length"
        :label="t('network.stat.blocked')"
        :tone="blocked.length > 0 ? 'warning' : undefined"
        data-testid="network.stat.blocked"
      >
        <template #icon><Ban aria-hidden="true" /></template>
        <CommonChip v-if="blockedTimes > 0">{{
          t('network.stat.times', { n: blockedTimes }, blockedTimes)
        }}</CommonChip>
      </CommonStatTile>
    </div>

    <div class="flex gap-2">
      <CommonButton variant="outline" :disabled="loading" data-testid="network.refresh" @click="refresh()">
        <RefreshCw />{{ loading ? t('network.refreshing') : t('network.refresh') }}
      </CommonButton>
      <CommonButton variant="outline" data-testid="network.export" @click="exportLedger()">
        <Download />{{ t('network.export') }}
      </CommonButton>
    </div>

    <ErrorBlock v-if="error" :error="error" :title="t('network.loadFailed')" />
    <p v-else-if="!loading && rows.length === 0" class="text-text-2 text-sm" data-testid="network.empty">
      {{ t('network.empty') }}
    </p>

    <CommonListCard
      v-for="group in groups"
      :key="group.id"
      :title="group.label"
      :count="group.rows.length"
      :data-testid="`network.group.${group.id}`"
    >
      <ul role="list" class="m-0 flex list-none flex-col p-0">
        <li v-for="row in group.rows" :key="rowKey(row)">
          <CommonListRow :class="row.blocked > 0 ? 'bg-warning-soft' : undefined" data-testid="network.row">
            <template #lead>
              <CommonIconTile :applet="appletOf(group.id)?.id">
                <component :is="appletOf(group.id)?.icon ?? Globe" aria-hidden="true" />
              </CommonIconTile>
            </template>
            <template #title>
              <span class="font-mono" translate="no" data-testid="network.row.host">{{ hostPort(row) }}</span>
            </template>
            <template #meta>
              <span class="text-text-2 text-xs"
                >{{ reasonLabel(row.reason) }}{{ t('network.separator')
                }}<span data-testid="network.row.owner">{{ ownerLabel(row) }}</span></span
              >
            </template>
            <template #trailing>
              <CommonBadge v-if="row.blocked > 0" tone="warning" data-testid="network.row.blocked">{{
                t('network.blocked')
              }}</CommonBadge>
              <CommonBadge :tone="row.allowed ? 'success' : 'danger'" data-testid="network.row.status">{{
                row.allowed ? t('network.allowed') : t('network.notAllowed')
              }}</CommonBadge>
              <time
                class="text-text-3 text-xs"
                :datetime="row.lastUsed"
                :title="formatDateTime(row.lastUsed)"
                >{{ age(row.lastUsed) }}</time
              >
              <CommonButton
                v-if="linkFor(row)"
                size="xs"
                variant="ghost"
                data-testid="network.row.open"
                @click="open(row)"
              >
                <ExternalLink />{{ t('network.open') }}
              </CommonButton>
            </template>
          </CommonListRow>
        </li>
      </ul>
    </CommonListCard>
  </div>
</template>

<script setup lang="ts">
import { Download, ExternalLink, RefreshCw } from '@lucide/vue';
import type { LedgerEntry } from '@suite/contracts';
import {
  CommonButton,
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import { useCore, useShell, useShellInternal } from '#app/shell/use-shell';
import { hostPort, ownerLink, ownerOf, useLedger } from '../composables/ledger';

// Settings → Network (suite principles §3.4): every host {brand} reached or tried to, grouped by applet, with what
// configured it and whether it's allowed now. Open jumps to the owner; Export writes the ledger as JSON for an audit.

const shell = useShell();
const { registry } = useShellInternal();
const core = useCore();
const i18n = useI18n();
const { t } = i18n;
const { rows, groups, loading, error, refresh } = useLedger(core);

onMounted(() => void refresh());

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
      ...(cause instanceof Error ? { description: errorText(cause, shell.i18n) } : {}),
    });
  }
}
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="network.section">
    <p class="text-text-2 text-sm" data-testid="network.intro">{{ t('network.intro') }}</p>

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

    <section
      v-for="group in groups"
      :key="group.id"
      class="flex flex-col gap-2"
      :data-testid="`network.group.${group.id}`"
    >
      <h4 class="text-text text-sm font-medium">{{ group.label }}</h4>
      <div class="overflow-x-auto">
        <CommonTable>
          <CommonTableHeader>
            <CommonTableRow>
              <CommonTableHead>{{ t('network.column.host') }}</CommonTableHead>
              <CommonTableHead>{{ t('network.column.reason') }}</CommonTableHead>
              <CommonTableHead>{{ t('network.column.configuredBy') }}</CommonTableHead>
              <CommonTableHead>{{ t('network.column.firstSeen') }}</CommonTableHead>
              <CommonTableHead>{{ t('network.column.lastUsed') }}</CommonTableHead>
              <CommonTableHead class="text-right">{{ t('network.column.count') }}</CommonTableHead>
              <CommonTableHead class="text-right">{{ t('network.column.blocked') }}</CommonTableHead>
              <CommonTableHead>{{ t('network.column.status') }}</CommonTableHead>
              <CommonTableHead class="sr-only">{{ t('network.column.actions') }}</CommonTableHead>
            </CommonTableRow>
          </CommonTableHeader>
          <CommonTableBody>
            <CommonTableRow v-for="row in group.rows" :key="rowKey(row)" data-testid="network.row">
              <CommonTableCell class="font-mono" data-testid="network.row.host">{{
                hostPort(row)
              }}</CommonTableCell>
              <CommonTableCell>{{ reasonLabel(row.reason) }}</CommonTableCell>
              <CommonTableCell data-testid="network.row.owner">{{ ownerLabel(row) }}</CommonTableCell>
              <CommonTableCell>{{ formatDateTime(row.firstSeen) }}</CommonTableCell>
              <CommonTableCell>{{ formatDateTime(row.lastUsed) }}</CommonTableCell>
              <CommonTableCell class="text-right tabular-nums">{{ row.count }}</CommonTableCell>
              <CommonTableCell class="text-right tabular-nums">{{ row.blocked }}</CommonTableCell>
              <CommonTableCell>
                <StatusPill
                  :tone="row.allowed ? 'success' : 'danger'"
                  :label="row.allowed ? t('network.allowed') : t('network.notAllowed')"
                  data-testid="network.row.status"
                />
              </CommonTableCell>
              <CommonTableCell>
                <CommonButton
                  v-if="linkFor(row)"
                  size="xs"
                  variant="ghost"
                  data-testid="network.row.open"
                  @click="open(row)"
                >
                  <ExternalLink />{{ t('network.open') }}
                </CommonButton>
              </CommonTableCell>
            </CommonTableRow>
          </CommonTableBody>
        </CommonTable>
      </div>
    </section>
  </div>
</template>

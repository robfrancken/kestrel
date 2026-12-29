<script setup lang="ts">
import { isSuiteError } from '@suite/contracts';
import { CommonButton, CommonSwitch, CommonCard } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { visibleControls } from '#app/shared/controls';
import { useShell } from '#app/shell/use-shell';
import type { Agents } from '../composables/agents';
import type {
  McpConnectionGroup as ConnectionGroup,
  McpConnectionRow as ConnectionRow,
  OptInRequest,
} from '../composables/connections';
import { useFailedToast } from '../composables/failed';
import OptInDialog from './OptInDialog.vue';

// Each connection's access (plan §3.8 item 3), grouped by Project, then No Project. Read opens the opt-in dialog;
// turning it off needs nothing. Writes is never offered on staging or production, and needs Read; turning it on asks
// first (UI clarity audit item 24). A row that became protected after it was opted in shows Confirm again in place of
// its switches. A group's rows share their columns, so the badges and switches line up down the list (calm-UI pass,
// 2026-12-30).
const props = defineProps<{ groups: ConnectionGroup[]; setAccess: Agents['setAccess'] }>();
const shell = useShell();
const failed = useFailedToast();
const { t } = useI18n();

const pending = shallowRef<{ row: ConnectionRow; again: boolean; typed: boolean } | null>(null);
const dialogError = shallowRef<string | null>(null);
const busy = shallowRef(false);
const request = computed<OptInRequest | null>(() =>
  pending.value === null
    ? null
    : {
        name: pending.value.row.name,
        typed: pending.value.typed,
        preConnect: pending.value.row.preConnect,
        again: pending.value.again,
      },
);

function ask(row: ConnectionRow, again: boolean): void {
  dialogError.value = null;
  // Confirm again is always typed: only a protected connection needs it, whatever this list knows (review of #430).
  pending.value = { row, again, typed: again || row.protected };
}

function setRead(row: ConnectionRow, read: boolean): void {
  if (read) ask(row, false);
  else props.setAccess({ connectionId: row.id, read: false, writes: false }).catch(failed);
}

// Set before the confirm, so a double press asks, and turns writes on, once.
let settingWrites = false;

async function setWrites(row: ConnectionRow, writes: boolean): Promise<void> {
  if (settingWrites) return;
  settingWrites = true;
  const name = visibleControls(row.name);
  try {
    if (
      writes &&
      !(await shell.dialogs.confirm({
        title: t('mcp.connections.writesTitle', { name }),
        message: t('mcp.connections.writesMessage', { name }),
        confirmLabel: t('mcp.connections.writes'),
      }))
    )
      return;
    await props.setAccess({ connectionId: row.id, read: true, writes }).catch(failed);
  } finally {
    settingWrites = false;
  }
}

/** Why a connection's Writes switch is off (UI clarity, pass 2); null while it can be used. */
const writesBlocked = (row: ConnectionRow): string | null =>
  row.protected
    ? t('mcp.connections.writesProtected')
    : row.access?.read
      ? null
      : t('mcp.connections.writesNeedRead', { name: visibleControls(row.name) });

async function confirm(typedName: string): Promise<void> {
  const current = pending.value;
  if (!current || busy.value) return;
  busy.value = true;
  try {
    await props.setAccess({
      connectionId: current.row.id,
      read: true,
      writes: false,
      ...(current.typed ? { confirmName: typedName } : {}),
    });
    pending.value = null;
  } catch (cause) {
    // The core found the connection protected where this list didn't: ask for the name after all.
    if (isSuiteError(cause) && cause.data?.['reason'] === 'nameMismatch') {
      pending.value = { ...current, typed: true };
      dialogError.value = current.typed ? t('mcp.optIn.mismatch') : null;
    } else {
      pending.value = null;
      failed(cause);
    }
  } finally {
    busy.value = false;
  }
}

function cancel(): void {
  pending.value = null;
}

const groupId = (group: ConnectionGroup): string => group.project?.id ?? 'none';
</script>

<template>
  <CommonCard class="gap-3 p-4" data-testid="mcp.connections">
    <h4 class="text-text m-0 text-sm font-semibold">
      {{ t('mcp.connections.heading') }}
    </h4>
    <p class="text-text-2 text-sm">{{ t('mcp.connections.description') }} {{ t('mcp.provider') }}</p>
    <p v-if="groups.length === 0" class="text-text-2 text-sm" data-testid="mcp.connections.empty">
      {{ t('mcp.connections.empty') }}
    </p>
    <div
      v-for="group in groups"
      :key="groupId(group)"
      class="flex flex-col gap-1"
      :data-testid="`mcp.connections.group.${groupId(group)}`"
    >
      <h5 class="text-text-2 text-xs font-medium" :translate="group.project ? 'no' : undefined">
        {{ group.project ? visibleControls(group.project.name) : t('mcp.connections.noProject') }}
      </h5>
      <ul
        class="border-line divide-line grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] divide-y rounded-lg border"
      >
        <li
          v-for="row in group.rows"
          :key="row.id"
          class="col-span-5 grid grid-cols-subgrid items-center gap-x-5 px-3 py-2 text-sm"
          :data-testid="`mcp.connection.${row.id}`"
        >
          <span class="min-w-0 truncate" translate="no">{{ visibleControls(row.name) }}</span>
          <EnvironmentBadge :environment="row.environment" />
          <template v-if="row.access?.needsConfirm">
            <span class="text-text-2 col-span-2 text-xs" data-testid="mcp.connection.becameProtected">{{
              t('mcp.connections.becameProtected')
            }}</span>
            <CommonButton
              size="sm"
              variant="outline"
              :aria-label="t('mcp.connections.confirmAgainLabel', { name: visibleControls(row.name) })"
              :data-testid="`mcp.connection.${row.id}.confirmAgain`"
              @click="ask(row, true)"
            >
              {{ t('mcp.connections.confirmAgain') }}
            </CommonButton>
          </template>
          <template v-else>
            <label class="flex items-center gap-2">
              <CommonSwitch
                :model-value="row.access?.read ?? false"
                :aria-label="t('mcp.connections.readLabel', { name: visibleControls(row.name) })"
                :data-testid="`mcp.connection.${row.id}.read`"
                @update:model-value="(read: boolean) => setRead(row, read)"
              />
              <span aria-hidden="true">{{ t('mcp.connections.read') }}</span>
            </label>
            <label class="flex items-center gap-2">
              <CommonSwitch
                :model-value="row.access?.writes ?? false"
                :disabled="writesBlocked(row) !== null"
                :aria-label="t('mcp.connections.writesLabel', { name: visibleControls(row.name) })"
                :data-testid="`mcp.connection.${row.id}.writes`"
                @update:model-value="(writes: boolean) => void setWrites(row, writes)"
              />
              <span aria-hidden="true">{{ t('mcp.connections.writes') }}</span>
            </label>
            <span
              class="text-text-3 text-xs"
              :data-testid="writesBlocked(row) ? `mcp.connection.${row.id}.writesReason` : undefined"
              >{{ writesBlocked(row) }}</span
            >
          </template>
        </li>
      </ul>
    </div>
    <OptInDialog :request="request" :error="dialogError" :busy="busy" @confirm="confirm" @cancel="cancel" />
  </CommonCard>
</template>

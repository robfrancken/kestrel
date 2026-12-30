<script setup lang="ts">
import { isSuiteError, type AiAccess } from '@suite/contracts';
import { CommonButton, CommonSwitch } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import type { ConnectionGroup, ConnectionRow } from '#app/shared/composables/connection-groups';
import { visibleControls } from '#app/shared/controls';
import type { AiSettings } from '../composables/ai-settings';
import AccessDialog from './AccessDialog.vue';

// Each connection's opt-in (WP 5.16 plan §3.3.1, §3.8 item 3), grouped by Project, then No Project. Use with AI turns
// a connection that isn't protected on directly; a protected one opens the typed dialog. A row that became protected
// after it was opted in shows Confirm again in place of its switch, which always asks for the name.
const props = defineProps<{ groups: ConnectionGroup<AiAccess>[]; setAccess: AiSettings['setAccess'] }>();
const emit = defineEmits<{ failed: [cause: unknown] }>();
const { t } = useI18n();

const pending = shallowRef<{ row: ConnectionRow<AiAccess>; again: boolean } | null>(null);
const dialogError = shallowRef<string | null>(null);
const busy = shallowRef(false);
const request = computed(() =>
  pending.value === null ? null : { name: pending.value.row.name, again: pending.value.again },
);

function ask(row: ConnectionRow<AiAccess>, again: boolean): void {
  dialogError.value = null;
  pending.value = { row, again };
}

function setUse(row: ConnectionRow<AiAccess>, enabled: boolean): void {
  if (enabled && row.protected) return ask(row, false);
  props.setAccess({ connectionId: row.id, enabled }).catch((cause: unknown) => {
    // The core found the connection protected where this list didn't: ask for the name after all.
    if (isSuiteError(cause) && cause.data?.['reason'] === 'nameMismatch') ask(row, false);
    else emit('failed', cause);
  });
}

async function confirm(typedName: string): Promise<void> {
  const current = pending.value;
  if (!current || busy.value) return;
  busy.value = true;
  try {
    await props.setAccess({ connectionId: current.row.id, enabled: true, confirmName: typedName });
    pending.value = null;
  } catch (cause) {
    if (isSuiteError(cause) && cause.data?.['reason'] === 'nameMismatch')
      dialogError.value = t('ai-settings.access.mismatch');
    else {
      pending.value = null;
      emit('failed', cause);
    }
  } finally {
    busy.value = false;
  }
}

const groupId = (group: ConnectionGroup<AiAccess>): string => group.project?.id ?? 'none';
</script>

<template>
  <section class="flex flex-col gap-3" data-testid="ai-settings.connections">
    <h4 class="text-text text-sm font-medium">{{ t('ai-settings.connections.heading') }}</h4>
    <p class="text-text-2 text-sm">{{ t('ai-settings.connections.description') }}</p>
    <p v-if="groups.length === 0" class="text-text-2 text-sm" data-testid="ai-settings.connections.empty">
      {{ t('ai-settings.connections.empty') }}
    </p>
    <div
      v-for="group in groups"
      :key="groupId(group)"
      class="flex flex-col gap-1"
      :data-testid="`ai-settings.connections.group.${groupId(group)}`"
    >
      <h5 class="text-text-2 text-xs font-medium">
        {{ group.project ? visibleControls(group.project.name) : t('ai-settings.connections.noProject') }}
      </h5>
      <!-- A group's rows share their columns, so the badges and switches line up (calm-UI pass). -->
      <ul class="border-line divide-line grid grid-cols-[minmax(0,1fr)_auto_auto] divide-y rounded-lg border">
        <li
          v-for="row in group.rows"
          :key="row.id"
          class="col-span-3 grid grid-cols-subgrid items-center gap-x-5 px-3 py-2 text-sm"
          :data-testid="`ai-settings.connection.${row.id}`"
        >
          <span class="min-w-0 truncate" translate="no">{{ visibleControls(row.name) }}</span>
          <EnvironmentBadge :environment="row.environment" />
          <span
            v-if="row.access?.needsConfirm"
            class="flex flex-wrap items-center justify-end gap-x-3 gap-y-1"
          >
            <span
              class="text-text-2 text-xs"
              :data-testid="`ai-settings.connection.${row.id}.becameProtected`"
              >{{ t('ai-settings.connections.becameProtected') }}</span
            >
            <CommonButton
              size="sm"
              variant="outline"
              :aria-label="
                t('ai-settings.connections.confirmAgainLabel', { name: visibleControls(row.name) })
              "
              :data-testid="`ai-settings.connection.${row.id}.confirmAgain`"
              @click="ask(row, true)"
            >
              {{ t('ai-settings.connections.confirmAgain') }}
            </CommonButton>
          </span>
          <label v-else class="flex items-center gap-2">
            <CommonSwitch
              :model-value="row.access !== null"
              :aria-label="t('ai-settings.connections.useLabel', { name: visibleControls(row.name) })"
              :data-testid="`ai-settings.connection.${row.id}.use`"
              @update:model-value="(enabled: boolean) => setUse(row, enabled)"
            />
            <span aria-hidden="true">{{ t('ai-settings.connections.use') }}</span>
          </label>
        </li>
      </ul>
    </div>
    <AccessDialog
      :request="request"
      :error="dialogError"
      :busy="busy"
      @confirm="confirm"
      @cancel="pending = null"
    />
  </section>
</template>

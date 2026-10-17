<script setup lang="ts">
import type { ConnectionConfig, ConnectionState } from '@suite/contracts';
import { CommonButton, CommonKbd, CommonSpinner } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { HOME_DATABASES, useConnectionsUiStore } from '../stores/ui';

// Home's Databases section (home design §3 item 2, approved canvas): one panel of rows, recently opened first (newest
// first), then the rest by name; twelve until the header's "Show all". A row says the engine, the name, where it
// points, the environment and when it was last opened; hovered or focused it says Open ↵ instead. The window's
// connection is selected; the one being opened says Connecting….
defineProps<{ navigateAway: () => void }>();
const ctx = useShell();
const { t } = useI18n();
const store = useConnectionsStore();
const ui = useConnectionsUiStore();
const now = useNow();

/** Two-letter engine badges, monochrome (H6); an engine without one gets its id's first two letters. */
const BADGES: Record<string, string> = { postgres: 'PG', mysql: 'MY', mariadb: 'MA', sqlite: 'LT' };
const OPENING = new Set<ConnectionState>(['opening', 'preConnecting', 'sshConnecting', 'connecting']);
/** The Enter keycap, as the palettes draw it. */
const ENTER = '↵';
const COLUMNS = 'grid-cols-[24px_minmax(0,1.15fr)_minmax(0,1.5fr)_112px_92px]';

const byRecency = (a: ConnectionConfig, b: ConnectionConfig): number =>
  (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.name.localeCompare(b.name);
const sorted = computed(() => [...store.connections].sort(byRecency));
const shown = computed(() => (ui.showAllOnHome ? sorted.value : sorted.value.slice(0, HOME_DATABASES)));

/** The file for SQLite; else user@host:port, through the first SSH hop when there is one. */
function whereOf(c: ConnectionConfig): string {
  if (c.file) return c.file;
  const address = `${c.user ? `${c.user}@` : ''}${c.host ?? ''}${c.port === null ? '' : `:${c.port}`}`;
  const hop = c.ssh?.hops[0];
  const via = hop?.alias ?? hop?.host;
  return via ? t('connections.home.via', { address, host: via }) : address;
}

const rows = computed(() =>
  shown.value.map((connection) => ({
    connection,
    badge: BADGES[connection.engine] ?? connection.engine.slice(0, 2).toUpperCase(),
    where: whereOf(connection),
    opened: connection.lastUsedAt
      ? homeAge(connection.lastUsedAt, now.value, 'short', {
          now: t('shell.home.age.now'),
          yesterday: t('shell.home.age.yesterday'),
        })
      : '',
    selected: store.active?.id === connection.id,
    connecting: ui.opening?.connectionId === connection.id && OPENING.has(ui.opening.state),
  })),
);

/** Opening a connection leaves Home once it is open (composables/open.ts); a failure shows why and Home stays. */
function open(connectionId: string): void {
  void ctx.commands.execute('connections.open', { connectionId }).catch(() => undefined);
}
</script>

<template>
  <div class="border-line bg-surface-1 overflow-hidden rounded-xl border">
    <div
      class="text-text-3 grid h-9 items-center gap-4 px-4 text-[calc(var(--suite-ui-font-size)*11.5/13)]"
      :class="COLUMNS"
      aria-hidden="true"
      data-testid="home.databases.columns"
    >
      <span />
      <span>{{ t('connections.home.columns.name') }}</span>
      <span>{{ t('connections.home.columns.where') }}</span>
      <span>{{ t('connections.home.columns.environment') }}</span>
      <span class="text-right">{{ t('connections.home.columns.opened') }}</span>
    </div>
    <ul role="list">
      <li v-for="row in rows" :key="row.connection.id">
        <CommonButton
          variant="ghost"
          class="group border-line-faint hover:bg-surface-3 dark:hover:bg-surface-3 grid h-[44px] w-full items-center gap-4 rounded-none border-t px-4 text-left font-normal"
          :class="[
            COLUMNS,
            row.selected
              ? 'bg-accent-soft dark:bg-accent-soft shadow-[inset_2px_0_0_var(--selection-bar),inset_0_0_0_1px_var(--accent-ring)]'
              : '',
          ]"
          :aria-current="row.selected ? 'true' : undefined"
          :data-testid="`home.card.connection.${row.connection.id}`"
          @click="open(row.connection.id)"
        >
          <span
            class="border-line-strong text-text-2 flex size-[24px] items-center justify-center rounded-md border font-mono text-[calc(var(--suite-ui-font-size)*9.5/13)] font-semibold tracking-[0.02em]"
            aria-hidden="true"
            :data-testid="`home.card.connection.${row.connection.id}.engine`"
            >{{ row.badge }}</span
          >
          <span class="truncate font-medium" :title="row.connection.name">{{ row.connection.name }}</span>
          <span
            class="text-text-2 truncate font-mono text-xs"
            :title="row.where"
            :data-testid="`home.card.connection.${row.connection.id}.where`"
            >{{ row.where }}</span
          >
          <span class="flex min-w-0">
            <EnvironmentBadge :environment="row.connection.environment" :color="row.connection.color" />
          </span>
          <span class="flex justify-end text-xs whitespace-nowrap">
            <span
              v-if="row.connecting"
              class="text-text-2 inline-flex items-center gap-[7px]"
              :data-testid="`home.card.connection.${row.connection.id}.connecting`"
              ><CommonSpinner class="size-[13px]" />{{ t('connections.home.connecting') }}</span
            >
            <template v-else>
              <span
                class="text-text-3 tabular-nums group-hover:hidden group-focus-visible:hidden"
                :data-testid="`home.card.connection.${row.connection.id}.opened`"
                >{{ row.opened }}</span
              >
              <span
                class="text-text-2 hidden items-center gap-1.5 group-hover:inline-flex group-focus-visible:inline-flex"
                aria-hidden="true"
                >{{ t('connections.home.open') }}<CommonKbd>{{ ENTER }}</CommonKbd></span
              >
            </template>
          </span>
        </CommonButton>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import type { ConnectionConfig } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { ShieldCheck, Table2, SquareTerminal } from '@lucide/vue';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { effectiveSafety, whereOf } from '#app/applets/database/features/connections/composables/format';
import EngineBadge from '../EngineBadge.vue';

// "Jump back in" (approved design): the four most recently opened connections, newest first, as cards. The name opens
// the connection (its button covers the card); New query and Browse tables appear on hover or focus and run the query
// and Open Anything commands once the connection is open, when those commands exist. Production cards are outlined.
const RECENT = 4;
const ctx = useShell();
const { t } = useI18n();
const store = useConnectionsStore();
const settings = useSettingsStore();
const now = useNow();
const titleId = useId();

const cards = computed(() =>
  store.connections
    .filter((c) => c.lastUsedAt !== null)
    .sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? ''))
    .slice(0, RECENT)
    .map((connection) => ({
      connection,
      where: whereOf(connection, (address, host) => t('connections.home.via', { address, host })),
      safety: t(
        `connections.safety.${effectiveSafety(connection, settings.settings['safety.defaultLevels'])}`,
      ),
      opened: t('connections.recent.opened', {
        age: homeAge(connection.lastUsedAt ?? '', now.value, 'long', {
          now: t('shell.home.age.inSentence.now'),
          yesterday: t('shell.home.age.inSentence.yesterday'),
        }),
      }),
    })),
);

const canQuery = computed(() => ctx.commands.exists('query.newTab'));
const canBrowse = computed(() => ctx.commands.exists('openAnything.show'));

const open = (connectionId: string): Promise<unknown> =>
  ctx.commands.execute('connections.open', { connectionId }).catch(() => false);

/** Opens the connection, then runs `command` in it; nothing more when opening fails (its dialog says why). */
async function openThen(connection: ConnectionConfig, command: string, args: unknown): Promise<void> {
  if ((await open(connection.id)) !== true) return;
  await ctx.commands.execute(command, args).catch(() => undefined);
}

const ACTION =
  'border-line bg-surface-2 dark:bg-surface-2 text-text-2 hover:text-text hover:border-line-strong relative z-10 size-[26px] rounded-[5px] border';
</script>

<template>
  <section v-if="cards.length > 0" :aria-labelledby="titleId" data-testid="connections.recent">
    <div class="mb-3 flex h-[22px] items-center gap-2">
      <h2 :id="titleId" class="m-0 text-[length:var(--suite-ui-font-size)] font-semibold">
        {{ t('connections.recent.title') }}
      </h2>
      <span class="text-text-3 text-xs">{{ t('connections.recent.subtitle') }}</span>
    </div>
    <ul role="list" class="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
      <li
        v-for="card in cards"
        :key="card.connection.id"
        class="group border-line bg-surface-1 hover:bg-surface-3 hover:border-line-strong relative flex min-w-0 flex-col gap-3 rounded-lg border p-3.5"
        :style="
          card.connection.environment === 'production'
            ? { boxShadow: 'inset 0 0 0 1px var(--env-production-border)' }
            : undefined
        "
        :data-production="card.connection.environment === 'production' ? 'true' : undefined"
        :data-testid="`connections.recent.card.${card.connection.id}`"
      >
        <div class="flex min-w-0 items-center gap-2.5">
          <EngineBadge :engine="card.connection.engine" size="card" />
          <div class="flex min-w-0 flex-1 flex-col">
            <CommonButton
              variant="ghost"
              class="text-text h-auto min-w-0 justify-start truncate p-0 text-left text-[calc(var(--suite-ui-font-size)*14/13)] font-semibold tracking-[-0.01em] after:absolute after:inset-0 hover:bg-transparent dark:hover:bg-transparent"
              :aria-label="t('connections.recent.open', { name: card.connection.name })"
              :data-testid="`connections.recent.${card.connection.id}`"
              @click="open(card.connection.id)"
            >
              <span class="truncate" translate="no">{{ card.connection.name }}</span>
            </CommonButton>
            <span
              class="text-text-3 truncate font-mono text-[calc(var(--suite-ui-font-size)*11.5/13)]"
              translate="no"
              >{{ card.where }}</span
            >
          </div>
        </div>
        <div class="flex min-w-0 items-center gap-2">
          <EnvironmentBadge :environment="card.connection.environment" :color="card.connection.color" />
          <span class="text-text-3 flex min-w-0 items-center gap-1.5 text-xs">
            <ShieldCheck class="size-3 shrink-0" aria-hidden="true" />
            <span class="truncate">{{ card.safety }}</span>
          </span>
        </div>
        <div class="flex h-[26px] items-center gap-1.5">
          <span class="text-text-3 flex-1 truncate text-xs tabular-nums">{{ card.opened }}</span>
          <span
            class="flex gap-1.5 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none"
          >
            <CommonButton
              v-if="canQuery"
              variant="ghost"
              size="icon-xs"
              :class="ACTION"
              :aria-label="t('connections.recent.newQuery', { name: card.connection.name })"
              :title="t('connections.recent.newQuery', { name: card.connection.name })"
              :data-testid="`connections.recent.${card.connection.id}.newQuery`"
              @click="openThen(card.connection, 'query.newTab', { connectionId: card.connection.id })"
            >
              <SquareTerminal class="size-[13px]" />
            </CommonButton>
            <CommonButton
              v-if="canBrowse"
              variant="ghost"
              size="icon-xs"
              :class="ACTION"
              :aria-label="t('connections.recent.browse', { name: card.connection.name })"
              :title="t('connections.recent.browse', { name: card.connection.name })"
              :data-testid="`connections.recent.${card.connection.id}.browse`"
              @click="openThen(card.connection, 'openAnything.show', { query: '' })"
            >
              <Table2 class="size-[13px]" />
            </CommonButton>
          </span>
        </div>
      </li>
    </ul>
  </section>
</template>

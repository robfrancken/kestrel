<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { ChevronDown, Database, FolderPlus, MoreHorizontal, Plus, Upload } from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorDialog from '#app/shared/components/ErrorDialog.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import type { Failure } from '#app/shared/failure';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { connectionActions } from '#app/applets/database/features/connections/composables/actions';
import { useMenuEntries } from '#app/applets/database/features/connections/composables/menus';
import { useCount } from './count';

// The start page's header (approved design): the applet's name and how many connections and groups there are; Import
// (a file, or other apps when the import feature is there), New group, More (export, then other features'
// `welcomeActions`) and the one primary action, New connection, with its shortcut.
const ctx = useShell();
const { t } = useI18n();
const store = useConnectionsStore();
const actions = connectionActions(ctx);
const count = useCount();
const menuFailure = shallowRef<Failure | null>(null);
const welcomeEntries = useMenuEntries('welcomeActions', (failure) => (menuFailure.value = failure));

const summary = computed(() =>
  store.groups.length === 0
    ? t('connections.welcome.summary', { connections: count(store.connections.length) })
    : t('connections.welcome.summaryGroups', {
        connections: count(store.connections.length),
        groups:
          store.groups.length === 1
            ? t('connections.groupCount.one')
            : t('connections.groupCount.many', { count: store.groups.length }),
      }),
);

// UI clarity: why Export is disabled, or null when it isn't.
const exportBlocked = computed(() =>
  store.connections.length === 0 ? t('connections.welcome.exportNone') : null,
);

const run = (id: string, args?: unknown): void => void ctx.commands.execute(id, args).catch(() => undefined);
</script>

<template>
  <header class="flex flex-wrap items-center gap-3.5">
    <span
      class="border-line-strong bg-surface-3 text-text flex size-[42px] shrink-0 items-center justify-center rounded-[9px] border"
      aria-hidden="true"
    >
      <Database class="size-[21px]" />
    </span>
    <div class="flex min-w-0 flex-col gap-px">
      <h1 class="m-0 text-[calc(var(--suite-ui-font-size)*20/13)] font-semibold tracking-[-0.02em]">
        {{ t('connections.welcome.title') }}
      </h1>
      <div
        class="text-text-3 text-[calc(var(--suite-ui-font-size)*12.5/13)] tabular-nums"
        data-testid="connections.welcome.summary"
      >
        {{ summary }}
      </div>
    </div>
    <span class="flex-1" />
    <CommonDropdownMenu :modal="false">
      <CommonDropdownMenuTrigger as-child>
        <CommonButton variant="outline" data-testid="connections.welcome.import">
          <Upload class="size-3.5" />{{ t('connections.welcome.import') }}
          <ChevronDown class="text-text-3 size-3" />
        </CommonButton>
      </CommonDropdownMenuTrigger>
      <CommonDropdownMenuContent align="end">
        <CommonDropdownMenuItem
          :title="t('connections.file.importHint')"
          data-testid="connections.welcome.importFile"
          @select="actions.importFile()"
          >{{ t('connections.welcome.importFile') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          v-if="ctx.commands.exists('connections.importExternal')"
          data-testid="connections.welcome.importExternal"
          @select="run('connections.importExternal')"
          >{{ t('connections.welcome.importExternal') }}</CommonDropdownMenuItem
        >
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
    <CommonButton
      variant="outline"
      size="icon"
      :aria-label="t('connections.welcome.newGroup')"
      :title="t('connections.welcome.newGroup')"
      data-testid="connections.welcome.newGroup"
      @click="actions.newGroup()"
    >
      <FolderPlus class="size-[15px]" />
    </CommonButton>
    <CommonDropdownMenu :modal="false">
      <CommonDropdownMenuTrigger as-child>
        <CommonButton
          variant="outline"
          size="icon"
          :aria-label="t('connections.welcome.more')"
          :title="t('connections.welcome.more')"
          data-testid="connections.welcome.more"
        >
          <MoreHorizontal class="size-[15px]" />
        </CommonButton>
      </CommonDropdownMenuTrigger>
      <CommonDropdownMenuContent align="end">
        <CommonDropdownMenuItem
          :disabled="exportBlocked !== null"
          data-testid="connections.welcome.export"
          @select="actions.exportFile(store.connections.map((c) => c.id))"
          >{{ t('connections.welcome.export')
          }}<span
            v-if="exportBlocked"
            class="text-text-3 ml-auto text-xs"
            data-testid="connections.welcome.export.reason"
            >{{ exportBlocked }}</span
          ></CommonDropdownMenuItem
        >
        <template v-for="(entry, i) in welcomeEntries" :key="entry.key">
          <CommonDropdownMenuSeparator v-if="i === 0 || entry.group !== welcomeEntries[i - 1]?.group" />
          <CommonDropdownMenuItem
            :data-testid="`connections.welcome.action.${entry.command}`"
            @select="entry.run()"
            >{{ entry.label }}</CommonDropdownMenuItem
          >
        </template>
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
    <CommonButton data-testid="connections.welcome.new" @click="run('connections.new')">
      <Plus class="size-[15px]" />{{ t('connections.welcome.new') }}
      <ShortcutHint command-id="connections.new" />
    </CommonButton>
    <ErrorDialog v-model:failure="menuFailure" />
  </header>
</template>

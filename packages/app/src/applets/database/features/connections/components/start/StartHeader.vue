<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonPageHeader,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorDialog from '#app/shared/components/ErrorDialog.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import type { Failure } from '#app/shared/failure';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { connectionActions } from '#app/applets/database/features/connections/composables/actions';
import { useMenuEntries } from '#app/applets/database/features/connections/composables/menus';
import StartFilter from './StartFilter.vue';

// The start page's header (UI-4a; UI-21, board NebList): "Databases", one sentence of how many there are (and how many
// belong to the window's Project), "Find a database", the one main action, Add a database, with its shortcut, and a ···
// menu for the rest: New
// group, bringing connections in from other apps (when the import feature is there) or a file, Export, then other
// features' `welcomeActions`.
const props = defineProps<{ summary: string }>();
const ctx = useShell();
const { t } = useI18n();
const store = useConnectionsStore();
const actions = connectionActions(ctx);
const menuFailure = shallowRef<Failure | null>(null);
const welcomeEntries = useMenuEntries('welcomeActions', (failure) => (menuFailure.value = failure));

// UI clarity: why Export is disabled, or null when it isn't.
const exportBlocked = computed(() =>
  store.connections.length === 0 ? t('connections.welcome.exportNone') : null,
);

const run = (id: string, args?: unknown): void => void ctx.commands.execute(id, args).catch(() => undefined);
</script>

<template>
  <CommonPageHeader :menu-label="t('connections.welcome.more')" data-testid="connections.welcome.header">
    <template #title>
      <span data-testid="connections.welcome.title">{{ t('connections.welcome.title') }}</span>
    </template>
    <template #status>
      <p class="text-text-2 m-0" data-testid="connections.welcome.summary">{{ props.summary }}</p>
    </template>
    <template #actions>
      <StartFilter />
      <CommonButton data-testid="connections.welcome.new" @click="run('connections.new')">
        {{ t('connections.welcome.new') }}
        <ShortcutHint command-id="connections.new" />
      </CommonButton>
    </template>
    <template #menu>
      <CommonDropdownMenuItem data-testid="connections.welcome.newGroup" @select="actions.newGroup()">{{
        t('connections.welcome.newGroup')
      }}</CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem
        v-if="ctx.commands.exists('connections.importExternal')"
        data-testid="connections.welcome.importExternal"
        @select="run('connections.importExternal')"
        >{{ t('connections.welcome.importExternal') }}</CommonDropdownMenuItem
      >
      <CommonDropdownMenuItem
        :title="t('connections.file.importHint')"
        data-testid="connections.welcome.importFile"
        @select="actions.importFile()"
        >{{ t('connections.welcome.importFile') }}</CommonDropdownMenuItem
      >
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
    </template>
  </CommonPageHeader>
  <ErrorDialog v-model:failure="menuFailure" />
</template>

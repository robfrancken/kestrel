<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { FileText } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { useDetectedApps } from '#app/shared/composables/detected-apps';
import { useShell } from '#app/shell/use-shell';
import { connectionActions } from '#app/applets/database/features/connections/composables/actions';
import { useCount } from './count';
import StartPanel from './StartPanel.vue';
import { LINK, PANEL_ROW } from './styles';

// Import from other apps, on the first run (approved design): every app the import feature checked on this computer,
// each found one with its count and an Import that opens that feature's wizard at it, and "Import a file…"; without
// that feature only "Import a file…" is left. An app it found but couldn't read says why; one kept where the system
// asks before another app reads it is "Import from <app>…", which asks for its file (ROB-130). Once there are
// connections, the start page says the same in one notice (ImportNotice.vue).
const ctx = useShell();
const { t } = useI18n();
const actions = connectionActions(ctx);
const count = useCount();
const apps = useDetectedApps(ctx);

const importApp = (source: string): void =>
  void ctx.commands.execute('connections.importExternal', { source }).catch(() => undefined);
</script>

<template>
  <StartPanel :title="t('connections.import.firstRunTitle')" level="h2" data-testid="connections.import">
    <template #aside>
      <span class="flex-1" />
      <CommonButton
        variant="ghost"
        :class="LINK"
        :title="t('connections.file.importHint')"
        data-testid="connections.import.file"
        @click="actions.importFile()"
      >
        <FileText class="size-[13px]" />{{ t('connections.import.file') }}
      </CommonButton>
    </template>
    <p v-if="apps.length > 0" class="text-text-3 m-0 px-3.5 pb-2.5 text-xs leading-normal">
      {{ t('connections.import.firstRunIntro') }}
    </p>
    <div
      v-for="app in apps"
      :key="app.source"
      :class="[PANEL_ROW, 'h-11', app.status === 'notFound' ? 'text-text-3' : '']"
      :data-testid="`connections.import.app.${app.source}`"
    >
      <CommonButton
        v-if="app.status === 'chooseFile'"
        variant="ghost"
        :class="LINK"
        :data-testid="`connections.import.app.${app.source}.chooseFile`"
        @click="importApp(app.source)"
        >{{ t('connections.import.chooseFile', { name: app.name }) }}</CommonButton
      >
      <!-- A reason shrinks before the name does. -->
      <span
        v-else
        :class="[
          app.found ? 'font-medium' : '',
          app.reason === undefined ? 'min-w-0 flex-1 truncate' : 'shrink-0',
        ]"
        translate="no"
        >{{ app.name }}</span
      >
      <template v-if="app.found">
        <span v-if="app.count !== null" class="text-text-3 text-xs tabular-nums">{{ count(app.count) }}</span>
        <span
          v-if="app.reason !== undefined"
          class="text-text-3 min-w-0 flex-1 truncate text-right text-xs"
          :title="app.reason"
          :data-testid="`connections.import.app.${app.source}.reason`"
          >{{ app.reason }}</span
        >
        <CommonButton
          variant="outline"
          size="sm"
          :aria-label="t('connections.import.actionLabel', { name: app.name })"
          :data-testid="`connections.import.app.${app.source}.import`"
          @click="importApp(app.source)"
          >{{ t('connections.import.action') }}</CommonButton
        >
      </template>
      <span v-else-if="app.status === 'notFound'" class="text-xs">{{
        t('connections.import.notFound')
      }}</span>
    </div>
  </StartPanel>
</template>

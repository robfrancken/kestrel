<script setup lang="ts">
import { toSuiteError, type SuiteError } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonRadioGroup,
  CommonRadioGroupItem,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import { useShell } from '#app/shell/use-shell';
import { useMonitorServersStore } from '../stores/servers';
import { useMonitorUiStore } from '../stores/ui';

// Watch a server (monitor applet design §5.2): a short dialog with one list and one choice, the saved Servers not yet
// watched, each with its host. A record of a machine already watched can't be picked: it says which record watches it
// ("watched as deploy@web-1"), and that one can switch its login instead. Add a server… opens Settings → Servers.
// Watching installs nothing and asks nothing; its first check starts at once (MON-2).
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorServersStore();
const ui = useMonitorUiStore();
const picked = shallowRef<string>('');
const busy = shallowRef(false);
const failure = shallowRef<SuiteError | null>(null);

const choices = computed(() =>
  store.available.map((server) => {
    const watcher = server.sameMachineAs === null ? null : store.serverOf(server.sameMachineAs);
    return {
      ...server,
      watchedAs: watcher ? `${watcher.access.login}@${watcher.name}` : null,
    };
  }),
);

watch(
  () => ui.watching,
  (open) => {
    if (!open) return;
    failure.value = null;
    picked.value = choices.value.find((choice) => choice.watchedAs === null)?.serverId ?? '';
  },
);

async function confirm(): Promise<void> {
  if (picked.value === '' || busy.value) return;
  busy.value = true;
  try {
    const watched = await ctx.core.monitor.servers.watch({ serverId: picked.value });
    ui.watching = false;
    await store.load();
    ui.openServer(watched.serverId);
  } catch (error) {
    failure.value = toSuiteError(error);
  } finally {
    busy.value = false;
  }
}

function addServer(): void {
  ui.watching = false;
  void ctx.commands.execute('settings.open', { section: 'servers' }).catch(() => undefined);
}
</script>

<template>
  <CommonDialog :open="ui.watching" @update:open="(open: boolean) => (ui.watching = open)">
    <CommonDialogContent class="sm:max-w-md" data-testid="monitor.watch.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('monitor.watch.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('monitor.watch.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p v-if="choices.length === 0" class="text-text-2 m-0 text-sm" data-testid="monitor.watch.none">
        {{ t('monitor.watch.none') }}
      </p>
      <CommonRadioGroup
        v-else
        v-model="picked"
        class="flex flex-col gap-1"
        :aria-label="t('monitor.watch.title')"
      >
        <label
          v-for="choice in choices"
          :key="choice.serverId"
          class="hover:bg-accent-soft flex items-center gap-3 rounded-[10px] px-2.5 py-2"
          :class="choice.watchedAs ? 'opacity-60' : 'cursor-pointer'"
        >
          <CommonRadioGroupItem
            :value="choice.serverId"
            :disabled="choice.watchedAs !== null"
            :data-testid="`monitor.watch.server.${choice.serverId}`"
          />
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="text-text truncate text-sm font-medium" translate="no">{{ choice.name }}</span>
            <span class="text-text-3 truncate font-mono text-xs" translate="no">{{ choice.host }}</span>
          </span>
          <span
            v-if="choice.watchedAs"
            class="text-text-3 text-xs"
            :data-testid="`monitor.watch.server.${choice.serverId}.watchedAs`"
            >{{ t('monitor.watch.watchedAs', { login: choice.watchedAs }) }}</span
          >
        </label>
      </CommonRadioGroup>
      <p v-if="failure" role="alert" class="text-danger m-0 text-sm" data-testid="monitor.watch.error">
        {{ errorText(failure, ctx.i18n) }}
      </p>
      <CommonDialogFooter class="sm:justify-between">
        <CommonButton variant="ghost" data-testid="monitor.watch.addServer" @click="addServer">{{
          t('monitor.watch.addServer')
        }}</CommonButton>
        <span class="flex gap-2">
          <CommonButton variant="secondary" data-testid="monitor.watch.cancel" @click="ui.watching = false">{{
            t('monitor.watch.cancel')
          }}</CommonButton>
          <CommonButton
            :disabled="picked === '' || busy"
            data-testid="monitor.watch.confirm"
            @click="confirm"
            >{{ t('monitor.watch.confirm') }}</CommonButton
          >
        </span>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

<script setup lang="ts">
import { toSuiteError, type SuiteError, type KnownHost } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { Trash2 } from '@lucide/vue';
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { useConnectionsUiStore } from '../stores/ui';

// The known SSH hosts (WP 1.11 scope item 6): {brand}'s own entries, which can be removed, and the user's
// ~/.ssh/known_hosts, which {brand} only reads. Removing a changed host's old key is how a new key gets accepted.
const ui = useConnectionsUiStore();
const ctx = useShell();
const { t } = useI18n();
const hosts = shallowRef<KnownHost[]>([]);
const error = shallowRef<SuiteError | null>(null);

async function load(): Promise<void> {
  error.value = null;
  try {
    hosts.value = await ctx.core.knownHosts.list();
  } catch (e) {
    error.value = toSuiteError(e);
  }
}

watch(
  () => ui.knownHosts,
  (open) => {
    if (open) void load();
  },
  { immediate: true },
);

async function remove(host: KnownHost): Promise<void> {
  const ok = await ctx.dialogs.confirm({
    title: t('connections.knownHosts.removeTitle'),
    message: t('connections.knownHosts.removeMessage', { host: host.host, port: host.port }),
    confirmLabel: t('connections.knownHosts.removeConfirm'),
    destructive: true,
  });
  if (!ok) return;
  try {
    await ctx.core.knownHosts.remove({ id: host.id });
  } catch (e) {
    ctx.toasts.show({
      kind: 'error',
      title: t('connections.knownHosts.removeFailed'),
      description: errorText(toSuiteError(e), ctx.i18n),
    });
  }
  await load();
}

const added = (iso: string): string => new Date(iso).toLocaleDateString();
</script>

<template>
  <CommonDialog :open="ui.knownHosts" @update:open="(open: boolean) => (ui.knownHosts = open)">
    <CommonDialogContent class="sm:max-w-3xl" data-testid="connections.knownHosts">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('connections.knownHosts.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('connections.knownHosts.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <template v-if="error">
        <ErrorBlock :error="error" />
        <CommonButton
          size="sm"
          variant="outline"
          class="justify-self-start"
          data-testid="connections.knownHosts.retry"
          @click="load"
          >{{ t('connections.knownHosts.retry') }}</CommonButton
        >
      </template>
      <p
        v-else-if="hosts.length === 0"
        class="text-muted-foreground text-sm"
        data-testid="connections.knownHosts.empty"
      >
        {{ t('connections.knownHosts.empty') }}
      </p>
      <ul
        v-else
        class="grid max-h-[60vh] gap-1 overflow-y-auto"
        :aria-label="t('connections.knownHosts.title')"
      >
        <li
          v-for="host in hosts"
          :key="host.id"
          class="grid grid-cols-[1fr_auto] items-center gap-2 rounded border p-2 text-sm"
          :data-testid="`connections.knownHosts.row.${host.id}`"
        >
          <div class="grid min-w-0 gap-0.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-medium">{{ host.host }}</span>
              <span class="text-muted-foreground">{{
                t('connections.knownHosts.port', { port: host.port })
              }}</span>
              <CommonBadge variant="outline">{{ host.keyType }}</CommonBadge>
              <CommonBadge variant="secondary">{{
                host.source === 'openssh'
                  ? t('connections.knownHosts.openssh')
                  : t('connections.knownHosts.suite')
              }}</CommonBadge>
            </div>
            <span class="text-muted-foreground font-mono text-xs break-all">{{
              host.fingerprintSha256
            }}</span>
            <span class="text-muted-foreground text-xs">{{
              t('connections.knownHosts.added', { date: added(host.addedAt) })
            }}</span>
          </div>
          <CommonButton
            v-if="host.source === 'suite'"
            variant="ghost"
            size="icon-sm"
            :aria-label="t('connections.knownHosts.remove', { host: host.host })"
            :title="t('connections.knownHosts.remove', { host: host.host })"
            :data-testid="`connections.knownHosts.remove.${host.id}`"
            @click="remove(host)"
          >
            <Trash2 class="size-3.5" />
          </CommonButton>
          <span v-else class="text-muted-foreground text-xs">{{ t('connections.knownHosts.readOnly') }}</span>
        </li>
      </ul>
    </CommonDialogContent>
  </CommonDialog>
</template>

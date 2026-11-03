<script setup lang="ts">
import type { NativeService } from '@suite/contracts';
import { Copy, Database, Download, Mail, Play, ScrollText, Square, Trash2 } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { useShell } from '#app/shell/use-shell';
import { available } from '../composables/commands';
import {
  buildOf,
  mailUrl,
  nativeAction,
  nativeDatabaseHandoff,
  nativeName,
  nativeTone,
} from '../composables/native';
import { installText, megabytes, runtimeKey } from '../composables/runtimes';
import { envText } from '../composables/services';
import { useManagedStore } from '../stores/managed';
import { useNativeStore } from '../stores/native';
import { useSitesStore } from '../stores/sites';

// One native instance (local sites Phase 3 plan §3.3): its loopback address, version, data and the sites that use it,
// then its one main action (Install, Start or Stop for all sites, which asks first), Open in database or Open mail while it runs, its log, the .env
// lines with Copy ({brand} never writes them), and Remove. Without a build for this computer it says to use a
// Compose service instead.
const props = defineProps<{ service: NativeService }>();
const { t, locale } = useI18n();
const ctx = useShell();
const store = useNativeStore();
const managed = useManagedStore();
const sites = useSitesStore();

const id = (part?: string): string =>
  `sites.native.${props.service.id}${part === undefined ? '' : `.${part}`}`;
const action = computed(() => nativeAction(props.service));
const busy = computed(() => store.busy.has(props.service.id));
const installing = computed(() => {
  const build = buildOf(managed.runtimes, props.service);
  return build === null ? null : (managed.progress.get(runtimeKey(build)) ?? null);
});
const database = computed(() =>
  available(nativeDatabaseHandoff(props.service), (command) => ctx.commands.exists(command)),
);
const mail = computed(() => mailUrl(props.service));

const stateLabel = computed(() =>
  props.service.available ? t(`sites.native.state.${props.service.state}`) : t('sites.native.unavailable'),
);

const details = computed(() => {
  const { service } = props;
  if (!service.available) return t('sites.native.useCompose');
  const parts: string[] = [];
  if (service.port !== null) parts.push(t('sites.native.address', { port: service.port }));
  if (service.uiPort !== null) parts.push(t('sites.native.ui', { port: service.uiPort }));
  if (service.version !== null) parts.push(service.version);
  if (service.dataBytes !== null)
    parts.push(t('sites.native.data', { size: megabytes(service.dataBytes, locale.value) }));
  return parts.join(t('sites.native.separator'));
});

const users = computed(() =>
  props.service.usedBy.map((siteId) => sites.sites.find((site) => site.id === siteId)?.name ?? siteId),
);

async function run(): Promise<void> {
  if (action.value === 'install') void store.install(props.service);
  else if (action.value === 'start') void store.start(props.service.id);
  else if (action.value === 'stop' && (await confirmStop())) void store.stop(props.service.id);
}

/** The instance is shared: Stop asks first, naming the sites that lose it (UI clarity audit item 45). */
function confirmStop(): Promise<boolean> {
  const name = nativeName(t, props.service);
  return ctx.dialogs.confirm({
    title: t('sites.native.stopTitle', { name }),
    message:
      users.value.length > 0
        ? t('sites.native.stopMessage', { sites: users.value.join(', ') })
        : t('sites.native.stopMessageNone'),
    confirmLabel: t('sites.native.stopConfirm', { name }),
  });
}

const ICONS = { install: Download, start: Play, stop: Square } as const;
// Why the main action and Remove are off (UI clarity, pass 2), the first reason that holds: their tooltip says so.
const busyWhy = computed(() => (busy.value ? t('sites.native.why.busy') : undefined));
const actionWhy = computed(
  () => busyWhy.value ?? (installing.value !== null ? t('sites.native.why.installing') : undefined),
);

function openDatabase(): void {
  const handoff = database.value;
  if (handoff !== null) void ctx.commands.execute(handoff.command, handoff.args);
}

function openMail(): void {
  if (mail.value !== null) void ctx.platform.openExternal(mail.value).catch(() => undefined);
}

async function copyEnv(): Promise<void> {
  await ctx.platform.clipboard.writeText(envText(props.service.env));
  ctx.toasts.show({ kind: 'success', title: t('sites.native.env.copied') });
}
</script>

<template>
  <li class="grid gap-1.5 py-3" :data-state="service.state" :data-testid="id()">
    <div class="flex items-start gap-3">
      <div class="min-w-0 flex-1">
        <p class="text-text-1 text-sm font-medium">{{ nativeName(t, service) }}</p>
        <p class="text-text-3 text-xs break-words">{{ details }}</p>
      </div>
      <StatusPill :tone="nativeTone(service.state)" :label="stateLabel" :data-testid="id('state')" />
    </div>
    <p v-if="users.length > 0" class="text-text-2 text-xs">
      {{ t('sites.native.usedBy', { sites: users.join(', ') }) }}
    </p>
    <p v-if="installing" class="text-text-2 text-xs" role="status">{{ installText(t, installing) }}</p>
    <p v-if="service.problem && service.state !== 'notInstalled'" class="text-danger text-xs" role="alert">
      {{ t(`sites.problem.${service.problem}`) }}
    </p>
    <div v-if="service.available" class="flex flex-wrap items-center gap-1.5">
      <CommonButton
        v-if="action"
        size="sm"
        :variant="action === 'stop' ? 'outline' : 'default'"
        :disabled="busy || installing !== null"
        :title="actionWhy"
        :data-testid="id(action)"
        @click="run"
      >
        <component :is="ICONS[action]" class="size-3.5" aria-hidden="true" />
        {{ t(`sites.native.${action}`) }}
      </CommonButton>
      <CommonButton
        v-if="database"
        size="sm"
        variant="ghost"
        :data-testid="id('openDatabase')"
        @click="openDatabase"
      >
        <Database class="size-3.5" aria-hidden="true" />
        {{ t('sites.native.openDatabase') }}
      </CommonButton>
      <template v-if="mail">
        <CommonButton size="sm" variant="ghost" :data-testid="id('openMail')" @click="openMail">
          <Mail class="size-3.5" aria-hidden="true" />
          {{ t('sites.native.openMail') }}
        </CommonButton>
        <span v-if="service.unread !== null" class="text-text-2 text-xs" :data-testid="id('unread')">{{
          t('sites.native.unread', { n: service.unread }, service.unread)
        }}</span>
      </template>
      <span class="flex-1" />
      <CommonButton
        v-if="service.state !== 'notInstalled'"
        size="sm"
        variant="ghost"
        :aria-label="t('sites.native.logsOf', { name: nativeName(t, service) })"
        :data-testid="id('logs')"
        @click="store.readLogs(service.id)"
      >
        <ScrollText class="size-3.5" aria-hidden="true" />
        {{ t('sites.native.logs') }}
      </CommonButton>
      <CommonButton
        v-if="service.env.length > 0"
        size="sm"
        variant="ghost"
        :aria-label="t('sites.native.env.copyOf', { name: nativeName(t, service) })"
        :data-testid="id('env.copy')"
        @click="copyEnv"
      >
        <Copy class="size-3.5" aria-hidden="true" />
        {{ t('sites.native.env.copy') }}
      </CommonButton>
      <CommonButton
        v-if="service.state !== 'notInstalled'"
        size="sm"
        variant="ghost"
        :disabled="busy"
        :title="busyWhy"
        :aria-label="t('sites.native.removeOf', { name: nativeName(t, service) })"
        :data-testid="id('remove')"
        @click="store.removing = service"
      >
        <Trash2 class="size-3.5" aria-hidden="true" />
        {{ t('sites.native.remove') }}
      </CommonButton>
    </div>
  </li>
</template>

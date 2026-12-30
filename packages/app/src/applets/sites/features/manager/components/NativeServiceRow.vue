<script setup lang="ts">
import type { NativeService } from '@suite/contracts';
import { Copy, Download, ExternalLink, Play, ScrollText, Square, Trash2 } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonMetaLine } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { available } from '../composables/commands';
import { copyEnvLines } from '../composables/copy-env';
import {
  buildOf,
  consoleUrl,
  mailUrl,
  nativeAction,
  nativeDatabaseHandoff,
  nativeName,
  nativeTone,
} from '../composables/native';
import { installText, megabytes, runtimeKey } from '../composables/runtimes';
import { useManagedStore } from '../stores/managed';
import { useNativeStore } from '../stores/native';
import { useSitesStore } from '../stores/sites';
import S3Buckets from './S3Buckets.vue';

// One native instance (local sites Phase 3 plan §3.3; UI design pass v2, board OutNative: a card with
// its state as a badge, and its address, version, data and the sites that use it in one quiet line), then its one main action (Install, Start or Stop for all sites, which asks first), Open in database or Open mail while it runs, its log, the .env
// lines with Copy ({brand} never writes them), and Remove. Without a build for this computer it says to use a
// Compose service instead. B8: an S3 instance opens RustFS's console while it runs, lists its buckets under the row,
// and copies its hidden secret key through the core.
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
const consoleLink = computed(() => consoleUrl(props.service));

const stateLabel = computed(() =>
  props.service.available ? t(`sites.native.state.${props.service.state}`) : t('sites.native.unavailable'),
);

/** Its loopback addresses, version and data, as chips; without a build here, none. */
const chips = computed(() => {
  const { service } = props;
  if (!service.available) return [];
  const list: { text: string; mono: boolean }[] = [];
  if (service.port !== null)
    list.push({ text: t('sites.native.address', { port: service.port }), mono: true });
  if (service.uiPort !== null)
    list.push({ text: t('sites.native.ui', { port: service.uiPort }), mono: true });
  if (service.version !== null) list.push({ text: service.version, mono: true });
  if (service.dataBytes !== null)
    list.push({
      text: t('sites.native.data', { size: megabytes(service.dataBytes, locale.value) }),
      mono: false,
    });
  return list;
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

/** Opens an instance's own web UI in the system browser: the CSP keeps it out of this window. */
function openUi(url: string | null): void {
  if (url !== null) void ctx.platform.openExternal(url).catch(() => undefined);
}
</script>

<template>
  <li
    class="border-line grid gap-2.5 rounded-xl border px-4 py-3"
    :data-state="service.state"
    :data-testid="id()"
  >
    <div class="flex flex-wrap items-center gap-3">
      <div class="grid min-w-0 flex-1 gap-1">
        <div class="flex flex-wrap items-center gap-2">
          <p class="text-text text-sm font-semibold">{{ nativeName(t, service) }}</p>
          <CommonBadge :tone="nativeTone(service.state)" dot :data-testid="id('state')">{{
            stateLabel
          }}</CommonBadge>
        </div>
        <CommonMetaLine
          v-if="chips.length > 0 || users.length > 0 || (mail && service.unread !== null)"
          class="text-xs"
        >
          <span v-for="chip in chips" :key="chip.text" :class="chip.mono && 'font-mono'">{{
            chip.text
          }}</span>
          <span v-if="users.length > 0" class="min-w-0 truncate">{{
            t('sites.native.usedBy', { sites: users.join(', ') })
          }}</span>
          <span v-if="mail && service.unread !== null"
            ><CommonBadge :tone="service.unread > 0 ? 'info' : 'neutral'" dot :data-testid="id('unread')">{{
              t('sites.native.unread', { n: service.unread }, service.unread)
            }}</CommonBadge></span
          >
        </CommonMetaLine>
        <p v-if="!service.available" class="text-text-3 text-xs">{{ t('sites.native.useCompose') }}</p>
      </div>
      <div v-if="service.available" class="flex shrink-0 flex-wrap items-center gap-1">
        <CommonButton
          v-if="database"
          size="sm"
          variant="ghost"
          :data-testid="id('openDatabase')"
          @click="openDatabase"
        >
          <ExternalLink class="size-3.5" aria-hidden="true" />
          {{ t('sites.native.openDatabase') }}
        </CommonButton>
        <CommonButton
          v-if="mail"
          size="sm"
          variant="ghost"
          :data-testid="id('openMail')"
          @click="openUi(mail)"
        >
          <ExternalLink class="size-3.5" aria-hidden="true" />
          {{ t('sites.native.openMail') }}
        </CommonButton>
        <CommonButton
          v-if="consoleLink"
          size="sm"
          variant="ghost"
          :data-testid="id('openConsole')"
          @click="openUi(consoleLink)"
        >
          <ExternalLink class="size-3.5" aria-hidden="true" />
          {{ t('sites.native.openConsole') }}
        </CommonButton>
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
          v-if="action"
          size="sm"
          variant="outline"
          :disabled-reason="actionWhy"
          :data-testid="id(action)"
          @click="run"
        >
          <component :is="ICONS[action]" class="size-3.5" aria-hidden="true" />
          {{ t(`sites.native.${action}`) }}
        </CommonButton>
        <CommonButton
          v-if="service.env.length > 0"
          size="icon-sm"
          variant="ghost"
          :aria-label="t('sites.native.env.copyOf', { name: nativeName(t, service) })"
          :title="t('sites.native.env.copy')"
          :data-testid="id('env.copy')"
          @click="copyEnvLines(service.env, 'sites.native.env')"
        >
          <Copy class="size-3.5" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          v-if="service.state !== 'notInstalled'"
          size="icon-sm"
          variant="ghost"
          :disabled-reason="busyWhy"
          :aria-label="t('sites.native.removeOf', { name: nativeName(t, service) })"
          :title="t('sites.native.remove')"
          :data-testid="id('remove')"
          @click="store.removing = service"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
        </CommonButton>
      </div>
    </div>
    <p v-if="installing" class="text-text-2 text-xs" role="status">{{ installText(t, installing) }}</p>
    <p
      v-if="service.problem && service.state !== 'notInstalled'"
      class="bg-danger-soft text-danger rounded-[10px] px-3 py-2 text-xs"
      role="alert"
    >
      {{ t(`sites.problem.${service.problem}`) }}
    </p>
    <S3Buckets v-if="service.kind === 's3' && service.state === 'running'" :service="service" />
  </li>
</template>

<script setup lang="ts">
import {
  SHARE_KINDS,
  SHARE_MINUTES,
  TUNNEL_TOKEN_KINDS,
  type ShareKind,
  type ShareTool,
} from '@suite/contracts';
import { Copy, Download } from '@lucide/vue';
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonRadioCard,
  CommonRadioCardGroup,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useMenuDialogFocus } from '#app/shared/focus';
import { useShell } from '#app/shell/use-shell';
import { failureText, installText, megabytes, runtimeGroups, runtimeKey } from '../composables/runtimes';
import { keyedUrl, minutesLeft, shareActive, useShareClock, usesVite } from '../composables/shares';
import { useManagedStore } from '../stores/managed';
import { useSharesStore } from '../stores/shares';
import { useSitesStore } from '../stores/sites';
import ShareQr from './ShareQr.vue';
import ShareTokens from './ShareTokens.vue';

// The Share dialog (local sites Phase 3 plan §3.4, PR 15; UI design pass v2, board OutShare). Before a share, it picks
// the way as radio cards (the LAN, with the private address and its interface named, or a Cloudflare, ngrok or Expose
// tunnel), how long as a segmented switch (60 minutes by default), the
// share key (on by default; off warns that anyone with the URL gets in) and Record visitors (capture and snapshot design
// §5.4: off, and unticked again at every new share). It says that a tunnel is public, what each tool keeps, and when
// Vite's dev server won't reach the other device. Nothing is shared until Start is pressed, and the core then asks.
// While shared, it shows the URL with the key, Copy, the QR code and Stop. With no cloudflared found, it says {brand}
// will download its own build, from the runtimes manifest, behind the same confirmation as every managed runtime
// (sites 13.18, Q13), and shows the download's progress; the tools are read again once it ends.
const { t, locale } = useI18n();
/** Opened from a menu (the site's ···), it returns focus to the menu's trigger (the keyboard hunt of 2026-11-18). */
const menuFocus = useMenuDialogFocus();
const ctx = useShell();
const store = useSharesStore();
const sites = useSitesStore();
const managed = useManagedStore();

const site = computed(() => (store.dialogFor === null ? null : (sites.byId(store.dialogFor) ?? null)));
const share = computed(() => site.value?.share ?? null);
const live = computed(() => (shareActive(share.value) ? share.value : null));

const kind = shallowRef<ShareKind>('lan');
const address = shallowRef('');
const minutes = shallowRef('60');
const requireKey = shallowRef(true);
const recordVisitors = shallowRef(false);
watch(
  () => store.dialogFor,
  (siteId) => {
    if (siteId !== null) void managed.load();
    kind.value = 'lan';
    minutes.value = '60';
    requireKey.value = true;
    recordVisitors.value = false;
  },
);
const addresses = computed(() => store.tools?.addresses ?? []);
watch(addresses, (list) => {
  if (!list.some((each) => each.address === address.value)) address.value = list[0]?.address ?? '';
});

const toolOf = (each: ShareKind): ShareTool | null =>
  store.tools?.tools.find((tool) => tool.kind === each) ?? null;
const tool = computed(() => toolOf(kind.value));

/** The newest cloudflared {brand} can download for this computer, while none is found; null where it has none. */
const cloudflared = computed(() =>
  toolOf('cloudflare')?.binary === null
    ? (runtimeGroups(managed.runtimes)
        .find((group) => group.kind === 'cloudflared')
        ?.rows.find((runtime) => runtime.state !== 'installed') ?? null)
    : null,
);
const cloudflaredInstall = computed(() =>
  cloudflared.value === null ? null : (managed.progress.get(runtimeKey(cloudflared.value)) ?? null),
);
const cloudflaredFailure = computed(() =>
  cloudflared.value === null ? null : (managed.failed.get(runtimeKey(cloudflared.value)) ?? null),
);
function downloadCloudflared(): void {
  if (cloudflared.value !== null) void managed.ask('cloudflared', cloudflared.value.version, false);
}
// An install ending, whichever way, may have put cloudflared in place.
watch(
  () => managed.finished,
  () => {
    if (store.dialogFor !== null) void store.loadTools();
  },
);
const tokenKind = computed(() =>
  (TUNNEL_TOKEN_KINDS as readonly string[]).includes(kind.value) && tool.value?.tokenNeeded === true
    ? (kind.value as (typeof TUNNEL_TOKEN_KINDS)[number])
    : null,
);
/** Why a way can't share now, or null. */
function blocked(each: ShareKind): string | null {
  if (each === 'lan') return addresses.value.length === 0 ? t('sites.share.noAddress') : null;
  const found = toolOf(each);
  if (each === 'cloudflare' && cloudflared.value !== null)
    return t('sites.share.cloudflaredNote', {
      size: megabytes(cloudflared.value.size, locale.value),
      host: cloudflared.value.host,
    });
  if (found === null || found.binary === null) return t(`sites.share.toolMissing.${each}`);
  return found.tokenNeeded && !found.hasToken ? t('sites.share.tokenNeeded') : null;
}
const ready = computed(
  () =>
    store.tools !== null &&
    blocked(kind.value) === null &&
    site.value !== null &&
    !store.starting.has(site.value.id),
);
// Why Start sharing is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const startWhy = computed(() => {
  if (store.tools === null) return t('sites.share.why.loading');
  const reason = blocked(kind.value);
  if (reason !== null) return reason;
  return site.value !== null && store.starting.has(site.value.id) ? t('sites.share.why.starting') : undefined;
});

const now = useShareClock();
const url = computed(() => {
  const found = live.value?.url ?? null;
  if (found === null || site.value === null) return null;
  return keyedUrl(found, store.secrets.get(site.value.id) ?? null);
});

function start(): void {
  if (!ready.value || site.value === null) return;
  const common = {
    siteId: site.value.id,
    minutes: Number(minutes.value) as (typeof SHARE_MINUTES)[number],
    requireKey: requireKey.value,
    recordVisitors: recordVisitors.value,
  };
  void store.start(
    kind.value === 'lan'
      ? { ...common, kind: 'lan', address: address.value }
      : { ...common, kind: kind.value },
  );
}

async function copy(): Promise<void> {
  if (url.value === null) return;
  await ctx.platform.clipboard.writeText(url.value);
  ctx.toasts.show({ kind: 'success', title: t('sites.share.copied') });
}
</script>

<template>
  <CommonDialog :open="site !== null" @update:open="(open: boolean) => !open && store.close()">
    <CommonDialogContent
      v-if="site"
      class="sm:max-w-lg"
      data-testid="sites.share.dialog"
      @open-auto-focus="menuFocus.onOpen()"
      @close-auto-focus="menuFocus.onClose"
    >
      <CommonDialogHeader class="flex-row items-start gap-3 text-left">
        <div class="grid min-w-0 gap-1">
          <CommonDialogTitle>{{ t('sites.share.title', { name: site.name }) }}</CommonDialogTitle>
          <CommonDialogDescription>{{ t('sites.share.description') }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>

      <div v-if="live" class="grid gap-3" data-testid="sites.share.live">
        <p class="text-sm" role="status" data-testid="sites.share.status">
          {{
            live.state === 'starting'
              ? t(`sites.share.starting.${live.kind}`)
              : t('sites.share.on', { minutes: minutesLeft(live, now) })
          }}
        </p>
        <p v-if="live.recordingVisitors" class="text-text-2 text-xs" data-testid="sites.share.recording">
          {{ t('sites.share.recordingVisitors') }}
        </p>
        <template v-if="url">
          <div class="flex min-w-0 items-center gap-2">
            <code
              class="bg-surface-3 min-w-0 flex-1 truncate rounded-sm px-2 py-1 text-xs"
              data-testid="sites.share.url"
              >{{ url }}</code
            >
            <CommonButton size="sm" variant="outline" data-testid="sites.share.copy" @click="copy">
              <Copy class="size-3.5" aria-hidden="true" />
              {{ t('sites.share.copy') }}
            </CommonButton>
          </div>
          <ShareQr
            :text="url"
            :label="t('sites.share.qrLabel', { name: site.name })"
            class="justify-self-center"
          />
        </template>
        <p v-if="live.kind !== 'lan'" class="text-warning text-xs">{{ t('sites.share.public') }}</p>
        <p v-if="!live.requireKey" class="text-warning text-xs">{{ t('sites.share.keyOff') }}</p>
      </div>

      <form v-else class="grid gap-4" @submit.prevent="start">
        <p v-if="share?.problem" class="text-danger text-xs" role="alert" data-testid="sites.share.problem">
          {{ t(`sites.share.problem.${share.problem}`) }}
        </p>
        <CommonRadioCardGroup v-model="kind" :aria-label="t('sites.share.way')">
          <CommonRadioCard
            v-for="each in SHARE_KINDS"
            :id="`sites-share-kind-${each}`"
            :key="each"
            :value="each"
            :data-testid="`sites.share.kind.${each}`"
          >
            <template #title>
              {{ t(`sites.share.kind.${each}`) }}
            </template>
            {{ t(`sites.share.kindHelp.${each}`) }}
          </CommonRadioCard>
        </CommonRadioCardGroup>
        <p
          v-if="kind !== 'cloudflare' && blocked(kind)"
          class="bg-warning-soft text-warning rounded-[10px] px-3 py-2 text-xs"
        >
          {{ blocked(kind) }}
        </p>
        <!-- Cloudflare's alone: no other kind needs cloudflared (hunt 7 S5). -->
        <p
          v-if="kind === 'cloudflare' && cloudflared && blocked('cloudflare')"
          class="bg-warning-soft text-warning flex items-center gap-2 rounded-[10px] px-3 py-2 text-xs"
          data-testid="sites.share.cloudflaredNote"
        >
          <Download class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 flex-1">{{ blocked('cloudflare') }}</span>
        </p>
        <div v-if="kind === 'cloudflare' && cloudflared" class="grid justify-items-start gap-1">
          <p
            v-if="cloudflaredInstall"
            class="text-text-2 text-xs"
            role="status"
            data-testid="sites.share.cloudflaredProgress"
          >
            {{ installText(t, cloudflaredInstall) }}
          </p>
          <template v-else>
            <p v-if="cloudflaredFailure" class="text-danger text-xs" role="alert">
              {{ failureText(t, cloudflaredFailure) }}
            </p>
            <CommonButton
              type="button"
              size="sm"
              variant="outline"
              data-testid="sites.share.cloudflaredDownload"
              @click="downloadCloudflared"
            >
              <Download class="size-3.5" aria-hidden="true" />
              {{ t('sites.share.cloudflaredDownload') }}
            </CommonButton>
          </template>
        </div>

        <div v-if="kind === 'lan' && addresses.length > 0" class="grid gap-1.5">
          <CommonLabel for="sites-share-address">{{ t('sites.share.address') }}</CommonLabel>
          <CommonNativeSelect
            id="sites-share-address"
            v-model="address"
            class="w-full"
            data-testid="sites.share.address"
          >
            <CommonNativeSelectOption v-for="each in addresses" :key="each.address" :value="each.address">{{
              t('sites.share.addressOption', { address: each.address, name: each.name })
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <div v-else-if="kind !== 'lan'" class="text-text-2 grid gap-1 text-xs">
          <p class="text-warning" data-testid="sites.share.publicWarning">{{ t('sites.share.public') }}</p>
          <p>{{ t(`sites.share.toolNote.${kind}`) }}</p>
          <p v-if="kind === 'expose'">{{ t('sites.share.exposeWebSockets') }}</p>
        </div>
        <ShareTokens v-if="tokenKind" :key="tokenKind" :kind="tokenKind" />

        <div class="flex flex-wrap items-center gap-3">
          <span id="sites-share-minutes" class="text-text-2 text-sm">{{ t('sites.share.minutes') }}</span>
          <CommonToggleGroup
            type="single"
            variant="outline"
            size="sm"
            :spacing="0"
            :model-value="minutes"
            aria-labelledby="sites-share-minutes"
            data-testid="sites.share.minutes"
            @update:model-value="
              (value: unknown) => typeof value === 'string' && value !== '' && (minutes = value)
            "
          >
            <CommonToggleGroupItem
              v-for="each in SHARE_MINUTES"
              :key="each"
              :value="String(each)"
              class="px-3 text-xs"
              :data-testid="`sites.share.minutes.${each}`"
              >{{ t(`sites.share.duration.${each}`) }}</CommonToggleGroupItem
            >
          </CommonToggleGroup>
        </div>

        <div class="grid gap-1">
          <div class="flex items-center gap-2">
            <CommonCheckbox
              id="sites-share-key"
              :model-value="requireKey"
              data-testid="sites.share.requireKey"
              @update:model-value="(on: boolean | 'indeterminate') => (requireKey = on === true)"
            />
            <CommonLabel for="sites-share-key">{{ t('sites.share.requireKey') }}</CommonLabel>
          </div>
          <p
            v-if="!requireKey"
            class="text-warning pl-6 text-xs"
            role="alert"
            data-testid="sites.share.keyOffWarning"
          >
            {{ t('sites.share.keyOff') }}
          </p>
        </div>

        <div class="grid gap-1">
          <div class="flex items-center gap-2">
            <CommonCheckbox
              id="sites-share-record"
              :model-value="recordVisitors"
              data-testid="sites.share.recordVisitors"
              @update:model-value="(on: boolean | 'indeterminate') => (recordVisitors = on === true)"
            />
            <CommonLabel for="sites-share-record">{{ t('sites.share.recordVisitors') }}</CommonLabel>
          </div>
          <p class="text-text-3 pl-6 text-xs">{{ t('sites.share.recordVisitorsHint') }}</p>
        </div>

        <p
          v-if="usesVite(site)"
          class="text-warning text-xs"
          role="note"
          data-testid="sites.share.viteWarning"
        >
          {{ t('sites.share.problem.viteNotShared') }}
        </p>
      </form>

      <CommonDialogFooter>
        <template v-if="live">
          <CommonButton variant="secondary" data-testid="sites.share.close" @click="store.close()">{{
            t('sites.share.close')
          }}</CommonButton>
          <CommonButton variant="destructive" data-testid="sites.share.stop" @click="store.stop(site.id)">{{
            t('sites.share.stop')
          }}</CommonButton>
        </template>
        <template v-else>
          <CommonButton variant="secondary" data-testid="sites.share.cancel" @click="store.close()">{{
            t('sites.share.cancel')
          }}</CommonButton>
          <CommonButton :disabled-reason="startWhy" data-testid="sites.share.start" @click="start">{{
            t('sites.share.start')
          }}</CommonButton>
        </template>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

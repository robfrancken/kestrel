<script setup lang="ts">
import {
  isSuiteError,
  SYNC_PASSPHRASE_MAX,
  SYNC_PASSPHRASE_MIN,
  SYNC_SCOPES,
  type SyncScope,
  type SyncSecretsMode,
} from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonIconTile,
  CommonInput,
  CommonLabel,
  CommonRadioGroup,
  CommonRadioGroupItem,
  CommonSwitch,
} from '@suite/ui-kit';
import { Cloud, FolderOpen, GitBranch, KeyRound, RefreshCw } from '@lucide/vue';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { formatDateTime } from '#app/shared/dates';
import { useCore, useShell } from '#app/shell/use-shell';
import { useSync } from '../composables/status';
import SyncReview from './SyncReview.vue';

// Settings → Sync (WP 5.20 plan §3.9): where sync goes and what that transport may do, what syncs, the secrets mode and
// a write-only passphrase, the status with Sync now and Turn off, and the review list. The path, host and branch come
// from the core and show as text only. Settings v2 (board SetSync): the status is a card (a cloud tile, when it last
// synced, the folder as a chip, an On badge, Sync now); what syncs is switch rows in a card; where it goes and the
// passwords are cards of their own.

const shell = useShell();
const { t } = useI18n();
const sync = useSync(useCore());
onMounted(() => void sync.load());

const status = computed(() => sync.status.value);
const on = computed(() => status.value !== null && status.value.target !== null);

const failed = (cause: unknown): void =>
  shell.toasts.show({
    kind: 'error',
    title: t('sync.failed'),
    ...(cause instanceof Error ? { reason: errorText(cause, shell.i18n) } : {}),
  });

/**
 * The folder or repository to sync through: main's folder dialog with grant `sync` in the desktop app; browser mode has
 * no folder dialog, so the path is typed in the shell's prompt instead.
 */
async function choose(kind: 'folder' | 'git'): Promise<void> {
  const title = t(kind === 'folder' ? 'sync.choose.folderTitle' : 'sync.choose.repoTitle');
  const path = shell.platform.isElectron
    ? await shell.platform.openDirectory({ title, grant: 'sync' })
    : await shell.dialogs.prompt({
        title,
        label: t('sync.choose.path'),
        confirmLabel: t('sync.choose.confirm'),
      });
  if (!path) return;
  await sync.configure({ kind, path }, [...SYNC_SCOPES], 'exclude').catch(failed);
}

function toggleScope(scope: SyncScope, checked: boolean): void {
  const current = status.value?.scopes ?? [];
  const scopes = checked ? [...current, scope] : current.filter((s) => s !== scope);
  // configure takes at least one scope: the last one can't be turned off here, only all of sync.
  if (scopes.length === 0) return;
  void sync.reconfigure({ scopes: SYNC_SCOPES.filter((s) => scopes.includes(s)) }).catch(failed);
}

const setSecrets = (mode: SyncSecretsMode): void => void sync.reconfigure({ secrets: mode }).catch(failed);

// The passphrase: typed here, sent once, never read back or shown again.
const passphrase = shallowRef('');
const passphraseError = shallowRef<string | null>(null);

/** The words for a refused passphrase: the core's reason, else its message. */
function refusal(cause: unknown): string {
  const reason = isSuiteError(cause) ? (cause.data as { reason?: unknown } | undefined)?.reason : undefined;
  if (reason === 'wrongPassphrase' || reason === 'passphraseUnknown') return t(`sync.passphrase.${reason}`);
  return cause instanceof Error ? cause.message : String(cause);
}

/** The length rule (SYNC_PASSPHRASE_MIN to _MAX), said in the UI's words before the core's schema refuses it. */
function lengthProblem(text: string): string | null {
  if (text.length < SYNC_PASSPHRASE_MIN) return t('sync.passphrase.tooShort', { min: SYNC_PASSPHRASE_MIN });
  if (text.length > SYNC_PASSPHRASE_MAX) return t('sync.passphrase.tooLong', { max: SYNC_PASSPHRASE_MAX });
  return null;
}

async function savePassphrase(text: string, replace = false): Promise<void> {
  passphraseError.value = lengthProblem(text);
  if (passphraseError.value !== null) return;
  try {
    await sync.setPassphrase(text, replace);
    passphrase.value = '';
  } catch (cause) {
    passphraseError.value = refusal(cause);
  }
}

// Set before a confirm or prompt, so a double press asks, and acts, once.
let asking = false;
async function once(work: () => Promise<void>): Promise<void> {
  if (asking) return;
  asking = true;
  try {
    await work();
  } finally {
    asking = false;
  }
}

const changePassphrase = (): Promise<void> =>
  once(async () => {
    const title = t('sync.passphrase.newTitle');
    const confirmLabel = t('sync.passphrase.next');
    const first = await shell.dialogs.prompt({
      title,
      label: t('sync.passphrase.newLabel'),
      secret: true,
      confirmLabel,
    });
    if (first === null) return;
    const again = await shell.dialogs.prompt({
      title,
      label: t('sync.passphrase.againLabel'),
      secret: true,
      confirmLabel: t('sync.passphrase.change'),
    });
    if (again === null) return;
    if (again !== first) {
      passphraseError.value = t('sync.passphrase.mismatch');
      return;
    }
    await savePassphrase(first, true);
  });

const forgetPassphrase = (): Promise<void> =>
  once(async () => {
    const confirmed = await shell.dialogs.confirm({
      title: t('sync.passphrase.forgetTitle'),
      message: t('sync.passphrase.forgetMessage'),
      confirmLabel: t('sync.passphrase.forgetConfirm'),
      destructive: true,
    });
    if (!confirmed) return;
    passphraseError.value = null;
    await sync.setPassphrase(null).catch(failed);
  });

const syncNow = (): void => void sync.now().catch(failed);

/** Turning off also drops what waits in To review and the passphrase saved here; the confirm says so. */
const turnOff = (): Promise<void> =>
  once(async () => {
    const waiting = sync.items.value.length;
    const message = [
      t('sync.turnOff.message'),
      waiting > 0 ? t('sync.turnOff.items', { count: waiting }, waiting) : '',
      status.value?.hasPassphrase ? t('sync.turnOff.passphrase') : '',
    ];
    const confirmed = await shell.dialogs.confirm({
      title: t('sync.turnOff.title'),
      message: message.filter(Boolean).join(' '),
      confirmLabel: t('sync.turnOff.confirm'),
      destructive: true,
    });
    if (confirmed) await sync.disable().catch(failed);
  });

const stateLabel = computed(() =>
  t(`sync.state.${sync.running.value ? 'syncing' : (status.value?.state ?? 'off')}`),
);
const sentence = computed(() => {
  const target = status.value?.target;
  if (!target) return '';
  if (target.kind === 'folder') return t('sync.target.folderSentence');
  const host = status.value?.git?.remoteHost;
  return host ? t('sync.target.gitSentence', { host }) : t('sync.target.noRemote');
});
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="sync.section">
    <ErrorBlock v-if="sync.error.value" :error="sync.error.value" />

    <CommonCard class="gap-3 p-4" data-testid="sync.status">
      <div class="flex flex-wrap items-center gap-3.5">
        <CommonIconTile :tone="on ? 'info' : undefined" :size="40"
          ><Cloud aria-hidden="true"
        /></CommonIconTile>
        <div class="min-w-0 flex-1">
          <p v-if="on && status" class="text-text m-0 font-semibold" data-testid="sync.lastSync">
            {{
              status.lastSyncAt
                ? t('sync.status.lastSync', { at: formatDateTime(status.lastSyncAt) })
                : t('sync.status.never')
            }}
          </p>
          <div class="mt-1 flex flex-wrap items-center gap-1.5">
            <CommonChip v-if="on && status?.target" mono class="max-w-full" translate="no"
              ><span class="truncate">{{ status.target.path }}</span></CommonChip
            >
            <CommonBadge :tone="on ? 'success' : 'neutral'" role="status" data-testid="sync.state">{{
              stateLabel
            }}</CommonBadge>
          </div>
        </div>
      </div>
      <template v-if="on && status">
        <p v-if="status.skipped > 0" class="text-text-2 text-sm" data-testid="sync.skipped">
          {{ t('sync.status.skipped', { count: status.skipped }, status.skipped) }}
        </p>
        <ErrorBlock v-if="status.error" :error="status.error" :title="t('sync.status.failed')" />
        <div class="flex flex-wrap gap-2">
          <CommonButton
            variant="outline"
            :disabled="sync.running.value"
            data-testid="sync.now"
            @click="syncNow"
          >
            <RefreshCw />{{ sync.running.value ? t('sync.nowRunning') : t('sync.now') }}
          </CommonButton>
          <CommonButton variant="ghost" data-testid="sync.turnOff" @click="turnOff">{{
            t('sync.turnOff.button')
          }}</CommonButton>
        </div>
      </template>
    </CommonCard>

    <section v-if="!on" class="flex flex-wrap gap-2" data-testid="sync.choose">
      <CommonButton variant="outline" data-testid="sync.chooseFolder" @click="choose('folder')">
        <FolderOpen />{{ t('sync.choose.folder') }}
      </CommonButton>
      <CommonButton variant="outline" data-testid="sync.chooseRepo" @click="choose('git')">
        <GitBranch />{{ t('sync.choose.repo') }}
      </CommonButton>
    </section>

    <template v-if="on && status?.target">
      <CommonCard class="gap-1 p-4" data-testid="sync.target">
        <h4 class="text-text m-0 flex items-center gap-2 text-sm font-semibold">
          <FolderOpen class="text-text-3 size-4 shrink-0" aria-hidden="true" />{{ t('sync.target.heading') }}
        </h4>
        <p class="text-text-2 text-xs">{{ t(`sync.target.${status.target.kind}`) }}</p>
        <p class="font-mono text-sm break-all" translate="no" data-testid="sync.target.path">
          {{ status.target.path }}
        </p>
        <p
          v-if="status.git?.branch"
          class="text-text-2 text-xs"
          translate="no"
          data-testid="sync.target.branch"
        >
          {{ t('sync.target.gitBranch', { branch: status.git.branch }) }}
        </p>
        <p class="text-text-2 text-sm" data-testid="sync.target.sentence">{{ sentence }}</p>
      </CommonCard>

      <CommonCard class="gap-0 px-4 py-1" data-testid="sync.scopes">
        <h4 class="text-text m-0 flex items-center gap-2 pt-3 pb-1 text-sm font-semibold">
          <RefreshCw class="text-text-3 size-4 shrink-0" aria-hidden="true" />{{ t('sync.scopes.heading') }}
        </h4>
        <div
          v-for="scope in SYNC_SCOPES"
          :key="scope"
          class="border-line-faint flex items-center gap-3 border-b py-3 last:border-b-0"
        >
          <CommonLabel :for="`sync-scope-${scope}`" class="flex-1">{{
            t(`sync.scopes.${scope}`)
          }}</CommonLabel>
          <CommonSwitch
            :id="`sync-scope-${scope}`"
            :model-value="status.scopes.includes(scope)"
            :data-testid="`sync.scope.${scope}`"
            @update:model-value="(value: boolean) => toggleScope(scope, value)"
          />
        </div>
      </CommonCard>

      <CommonCard class="gap-3 p-4" data-testid="sync.secrets">
        <h4 class="text-text m-0 flex items-center gap-2 text-sm font-semibold">
          <KeyRound class="text-text-3 size-4 shrink-0" aria-hidden="true" />{{ t('sync.secrets.heading') }}
        </h4>
        <CommonRadioGroup
          :model-value="status.secrets"
          class="grid gap-2"
          @update:model-value="(value) => setSecrets(value as SyncSecretsMode)"
        >
          <div v-for="mode in ['exclude', 'encrypt'] as const" :key="mode" class="flex items-center gap-2">
            <CommonRadioGroupItem
              :id="`sync-secrets-${mode}`"
              :value="mode"
              :data-testid="`sync.secrets.${mode}`"
            />
            <CommonLabel :for="`sync-secrets-${mode}`">{{ t(`sync.secrets.${mode}`) }}</CommonLabel>
          </div>
        </CommonRadioGroup>
        <div v-if="status.secrets === 'encrypt'" class="flex flex-col gap-2" data-testid="sync.passphrase">
          <CommonLabel for="sync-passphrase">{{ t('sync.passphrase.label') }}</CommonLabel>
          <p v-if="status.hasPassphrase" class="text-text-2 text-sm" data-testid="sync.passphrase.saved">
            {{ status.passphraseSaved ? t('sync.passphrase.saved') : t('sync.passphrase.eachStart') }}
          </p>
          <form class="flex gap-1.5" @submit.prevent="savePassphrase(passphrase)">
            <CommonInput
              id="sync-passphrase"
              v-model="passphrase"
              type="password"
              autocomplete="new-password"
              class="max-w-80 flex-1"
              :aria-describedby="'sync-passphrase-hint'"
              data-testid="sync.passphrase.input"
            />
            <CommonButton type="submit" variant="outline" data-testid="sync.passphrase.save">{{
              t('sync.passphrase.save')
            }}</CommonButton>
          </form>
          <p id="sync-passphrase-hint" class="text-text-2 text-xs">
            {{ t('sync.passphrase.hint', { min: SYNC_PASSPHRASE_MIN }) }}
          </p>
          <p
            v-if="passphraseError"
            class="text-destructive text-sm"
            role="alert"
            data-testid="sync.passphrase.error"
          >
            {{ passphraseError }}
          </p>
          <div v-if="status.hasPassphrase" class="flex flex-wrap gap-2">
            <CommonButton variant="outline" data-testid="sync.passphrase.change" @click="changePassphrase">{{
              t('sync.passphrase.change')
            }}</CommonButton>
            <CommonButton
              variant="ghost"
              data-testid="sync.passphrase.forget"
              @click="forgetPassphrase().catch(failed)"
              >{{ t('sync.passphrase.forget') }}</CommonButton
            >
          </div>
        </div>
      </CommonCard>

      <SyncReview
        :items="sync.items.value"
        @resolve="(ids, keep) => void sync.resolve(ids, keep).catch(failed)"
      />
    </template>
  </div>
</template>

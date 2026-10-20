<script setup lang="ts">
import { DEFAULT_ACCOUNT_HOST } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
  CommonRadioGroup,
  CommonRadioGroupItem,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { createSignIn, memoryOnlyByDefault, normalizeHost } from '../composables/sign-in';
import { useAccountsStore } from '../stores/accounts';
import DeviceCode from './DeviceCode.vue';
import SignInOutcome from './SignInOutcome.vue';

// The sign-in dialog (review design §4.1): github.com or a GitHub Enterprise host, then the device flow (the code in
// Geist Mono with Copy and Open GitHub, a waiting line, the outcome) or a personal access token. The device code
// itself never reaches this window; the user code is meant to be shown.
const props = defineProps<{ host: string | null }>();
const ctx = useShell();
const { t } = useI18n();
const store = useAccountsStore();
const signIn = createSignIn({
  core: ctx.core,
  dialogs: ctx.dialogs,
  t: (key, params) => (params ? t(key, params) : t(key)),
  accounts: () => store.accounts,
});
const { step, error, clientIdNeeded } = signIn;

const CLIENT_ID = /^[A-Za-z0-9._-]{1,100}$/;
const TOKEN = /^[\x21-\x7e]{1,1024}$/;

const startsEnterprise = props.host !== null && props.host !== DEFAULT_ACCOUNT_HOST;
const enterprise = shallowRef(startsEnterprise);
/** The host radio group's value. */
const hostKind = computed({
  get: () => (enterprise.value ? 'enterprise' : 'github'),
  set: (v: string) => (enterprise.value = v === 'enterprise'),
});
const hostText = shallowRef(startsEnterprise ? (props.host ?? '') : '');
const clientId = shallowRef('');
const mode = shallowRef<'code' | 'token'>('code');
const token = shallowRef('');
const memoryOnly = shallowRef(false);
const weakStorage = shallowRef(false);
/** Problems show once the user has tried to go on. */
const attempted = shallowRef(false);

const target = computed(() => (enterprise.value ? normalizeHost(hostText.value) : DEFAULT_ACCOUNT_HOST));
const askClientId = computed(() => mode.value === 'code' && (enterprise.value || clientIdNeeded.value));
const problems = computed(() => ({
  host: target.value === null,
  clientId: askClientId.value && !CLIENT_ID.test(clientId.value.trim()),
  token: mode.value === 'token' && !TOKEN.test(token.value.trim()),
}));
const busy = computed(() => step.value.kind === 'busy');

onMounted(() => {
  void store.ensure(ctx.core).catch(() => undefined);
  void ctx.core.app
    .info()
    .then((info) => {
      if (!memoryOnlyByDefault(info)) return;
      weakStorage.value = true;
      memoryOnly.value = true;
    })
    .catch(() => undefined);
});

function close(): void {
  signIn.close();
  store.signIn = null;
}
onBeforeUnmount(() => signIn.close());

async function submit(): Promise<void> {
  attempted.value = true;
  const host = target.value;
  if (host === null || problems.value.clientId || problems.value.token) return;
  if (mode.value === 'code') {
    await signIn.startDeviceFlow({
      host,
      clientId: askClientId.value ? clientId.value.trim() : null,
      memoryOnly: memoryOnly.value,
    });
    return;
  }
  await signIn.addToken({ host, token: token.value.trim(), memoryOnly: memoryOnly.value });
  if (step.value.kind === 'done') token.value = '';
}

function switchMode(next: 'code' | 'token'): void {
  mode.value = next;
  attempted.value = false;
  error.value = null;
}
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && close()">
    <CommonDialogContent class="max-h-[85vh] overflow-auto sm:max-w-lg" data-testid="accounts.signIn.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('accounts.signIn.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('accounts.signIn.description') }}</CommonDialogDescription>
      </CommonDialogHeader>

      <form
        v-if="step.kind === 'form' || step.kind === 'busy'"
        class="grid gap-3"
        data-testid="accounts.signIn.form"
        @submit.prevent="submit"
      >
        <fieldset class="grid gap-2" :disabled="busy">
          <legend class="mb-1 text-sm font-medium">{{ t('accounts.signIn.hostKind') }}</legend>
          <CommonRadioGroup v-model="hostKind" class="flex gap-4">
            <div class="flex items-center gap-2">
              <CommonRadioGroupItem
                id="accounts-sign-in-github"
                value="github"
                data-testid="accounts.signIn.hostKind.github"
              />
              <CommonLabel for="accounts-sign-in-github">{{ t('accounts.signIn.github') }}</CommonLabel>
            </div>
            <div class="flex items-center gap-2">
              <CommonRadioGroupItem
                id="accounts-sign-in-enterprise"
                value="enterprise"
                data-testid="accounts.signIn.hostKind.enterprise"
              />
              <CommonLabel for="accounts-sign-in-enterprise">{{
                t('accounts.signIn.enterprise')
              }}</CommonLabel>
            </div>
          </CommonRadioGroup>
          <div v-if="enterprise" class="grid gap-1">
            <CommonLabel for="accounts-sign-in-host">{{ t('accounts.signIn.host') }}</CommonLabel>
            <CommonInput
              id="accounts-sign-in-host"
              v-model="hostText"
              :placeholder="t('accounts.signIn.hostPlaceholder')"
              autocomplete="off"
              spellcheck="false"
              :aria-invalid="(attempted && problems.host) || undefined"
              :aria-describedby="attempted && problems.host ? 'accounts-sign-in-host-error' : undefined"
              data-testid="accounts.signIn.host"
            />
            <p
              v-if="attempted && problems.host"
              id="accounts-sign-in-host-error"
              class="text-danger text-xs"
              data-testid="accounts.signIn.hostError"
            >
              {{ t('accounts.signIn.hostInvalid') }}
            </p>
          </div>
        </fieldset>

        <div v-if="askClientId" class="grid gap-1">
          <CommonLabel for="accounts-sign-in-client-id">{{ t('accounts.signIn.clientId') }}</CommonLabel>
          <CommonInput
            id="accounts-sign-in-client-id"
            v-model="clientId"
            :placeholder="t('accounts.signIn.clientIdPlaceholder')"
            autocomplete="off"
            spellcheck="false"
            class="font-mono"
            :disabled="busy"
            :aria-invalid="(attempted && problems.clientId) || undefined"
            data-testid="accounts.signIn.clientId"
          />
          <p class="text-text-2 text-xs">{{ t('accounts.signIn.clientIdHint') }}</p>
          <p
            v-if="attempted && problems.clientId"
            class="text-danger text-xs"
            data-testid="accounts.signIn.clientIdError"
          >
            {{ t('accounts.signIn.clientIdInvalid') }}
          </p>
        </div>

        <div v-if="mode === 'token'" class="grid gap-1">
          <CommonLabel for="accounts-sign-in-token">{{ t('accounts.signIn.token') }}</CommonLabel>
          <CommonInput
            id="accounts-sign-in-token"
            v-model="token"
            type="password"
            autocomplete="off"
            spellcheck="false"
            class="font-mono"
            :disabled="busy"
            :aria-invalid="(attempted && problems.token) || undefined"
            data-testid="accounts.signIn.tokenInput"
          />
          <p class="text-text-2 text-xs">{{ t('accounts.signIn.tokenHint') }}</p>
          <div class="text-text-2 grid gap-1 text-xs" data-testid="accounts.signIn.tokenScopes">
            <p class="font-medium">{{ t('accounts.signIn.tokenScopes') }}</p>
            <ul class="list-disc pl-5">
              <li>{{ t('accounts.signIn.tokenClassic') }}</li>
              <li>{{ t('accounts.signIn.tokenFineGrained') }}</li>
            </ul>
            <p>{{ t('accounts.signIn.tokenNoChecks') }}</p>
          </div>
        </div>

        <div class="grid gap-1">
          <div class="flex items-center gap-2">
            <CommonCheckbox
              id="accounts-sign-in-memory-only"
              v-model="memoryOnly"
              :disabled="busy"
              data-testid="accounts.signIn.memoryOnly"
            />
            <CommonLabel for="accounts-sign-in-memory-only">{{
              t('accounts.signIn.memoryOnly')
            }}</CommonLabel>
          </div>
          <p v-if="weakStorage" class="text-text-2 text-xs" data-testid="accounts.signIn.memoryOnlyHint">
            {{ t('accounts.signIn.memoryOnlyHint') }}
          </p>
        </div>

        <ErrorBlock v-if="error" :error="error" :title="t('accounts.signIn.startFailed')" />
        <p
          v-if="busy"
          class="text-text-2 flex items-center gap-2 text-sm"
          role="status"
          data-testid="accounts.signIn.busy"
        >
          <CommonSpinner class="size-3.5" />
          {{ mode === 'code' ? t('accounts.signIn.starting') : t('accounts.signIn.tokenChecking') }}
        </p>

        <CommonDialogFooter class="items-center sm:justify-between">
          <CommonButton
            v-if="mode === 'code'"
            type="button"
            variant="ghost"
            :disabled="busy"
            data-testid="accounts.signIn.token"
            @click="switchMode('token')"
            >{{ t('accounts.signIn.useToken') }}</CommonButton
          >
          <CommonButton
            v-else
            type="button"
            variant="ghost"
            :disabled="busy"
            data-testid="accounts.signIn.useCode"
            @click="switchMode('code')"
            >{{ t('accounts.signIn.useCode') }}</CommonButton
          >
          <CommonButton
            v-if="mode === 'code'"
            type="submit"
            :disabled="busy"
            data-testid="accounts.signIn.start"
            >{{ t('accounts.signIn.start') }}</CommonButton
          >
          <CommonButton v-else type="submit" :disabled="busy" data-testid="accounts.signIn.tokenSubmit">{{
            t('accounts.signIn.tokenSubmit')
          }}</CommonButton>
        </CommonDialogFooter>
      </form>

      <DeviceCode
        v-else-if="step.kind === 'code'"
        :flow="step.flow"
        :slow-down="step.slowDown"
        @cancel="close"
      />
      <SignInOutcome v-else :step="step" @retry="signIn.retry()" @close="close" />
    </CommonDialogContent>
  </CommonDialog>
</template>

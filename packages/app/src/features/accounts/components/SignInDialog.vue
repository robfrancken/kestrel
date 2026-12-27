<script setup lang="ts">
import { defaultAccountHost, type AccountKind } from '@suite/contracts';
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
import {
  createSignIn,
  kindOfHost,
  memoryOnlyByDefault,
  normalizeHost,
  refusalKey,
  signInText,
} from '../composables/sign-in';
import { useAccountsStore } from '../stores/accounts';
import DeviceCode from './DeviceCode.vue';
import SignInOutcome from './SignInOutcome.vue';

// The sign-in dialog (review design §4.1): github.com or a GitHub Enterprise host, and from review Phase 3 (plan §3.3)
// gitlab.com or a self-managed GitLab host; then the device flow (the code in Geist Mono with Copy and Open, a waiting
// line, the outcome) or a personal access token. GitLab's sign-in asks for the api scope, and the dialog says so. The
// device code itself never reaches this window; the user code is meant to be shown.
const props = defineProps<{ host: string | null; kind: AccountKind | null }>();
const ctx = useShell();
const i18n = useI18n();
const { t } = i18n;
const store = useAccountsStore();
const signIn = createSignIn({
  core: ctx.core,
  dialogs: ctx.dialogs,
  t: (key, params) => (params ? t(key, params) : t(key)),
  accounts: () => store.accounts,
});
const { step, error, clientIdNeeded } = signIn;

const CLIENT_ID = /^[A-Za-z0-9._-]{1,100}$/;
const HOST_CHOICES = ['github', 'enterprise', 'gitlab', 'gitlabSelf'] as const;
const TOKEN = /^[\x21-\x7e]{1,1024}$/;

type HostChoice = 'github' | 'enterprise' | 'gitlab' | 'gitlabSelf';
const startKind = props.kind ?? kindOfHost(props.host, store.accounts);
const startsCustom = props.host !== null && props.host !== defaultAccountHost(startKind);
/** The host radio group's value: a kind's own host, or one the user types. */
const hostKind = shallowRef<HostChoice>(
  startKind === 'gitlab' ? (startsCustom ? 'gitlabSelf' : 'gitlab') : startsCustom ? 'enterprise' : 'github',
);
/** The kind of code host chosen: the prop only says which to open on. */
const codeHost = computed<AccountKind>(() => (hostKind.value.startsWith('gitlab') ? 'gitlab' : 'github'));
const custom = computed(() => hostKind.value === 'enterprise' || hostKind.value === 'gitlabSelf');
/** The text in the kind's words. */
const kt = computed(() => signInText({ t, te: (key) => i18n.te(key) }, codeHost.value));
const hostText = shallowRef(startsCustom ? (props.host ?? '') : '');
const clientId = shallowRef('');
const mode = shallowRef<'code' | 'token'>('code');
const token = shallowRef('');
const memoryOnly = shallowRef(false);
const weakStorage = shallowRef(false);
/** Problems show once the user has tried to go on. */
const attempted = shallowRef(false);

const target = computed(() =>
  custom.value ? normalizeHost(hostText.value) : defaultAccountHost(codeHost.value),
);
const askClientId = computed(() => mode.value === 'code' && (custom.value || clientIdNeeded.value));
const problems = computed(() => ({
  host: target.value === null,
  clientId: askClientId.value && !CLIENT_ID.test(clientId.value.trim()),
  token: mode.value === 'token' && !TOKEN.test(token.value.trim()),
}));
const busy = computed(() => step.value.kind === 'busy');
/** The form's steps: the intro says what the dialog is for there, not while it waits or once it is done. */
const onForm = computed(() => step.value.kind === 'form' || step.value.kind === 'busy');
/** Why Sign in with the token is off: there is nothing to send yet. */
const tokenWhy = computed(() => (token.value.trim() === '' ? t('accounts.signIn.tokenEmpty') : undefined));
/** A refusal the dialog words itself (another kind's host, a bot's token); others show as the core wrote them. */
const refused = computed(() => {
  const key = error.value === null ? null : refusalKey(error.value);
  if (key === null) return null;
  const other: AccountKind = codeHost.value === 'gitlab' ? 'github' : 'gitlab';
  return t(key, { host: target.value ?? hostText.value, other: t(`accounts.kind.${other}`) });
});
/** A token the code host turned down: what to do about it, in the dialog's words, rather than the host's own. */
const tokenRejected = computed(() => mode.value === 'token' && error.value?.code === 'AUTH_FAILED');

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
  // A new attempt starts clean, even one the form turns down before asking the core.
  error.value = null;
  const host = target.value;
  if (host === null || problems.value.clientId || problems.value.token) return;
  if (mode.value === 'code') {
    await signIn.startDeviceFlow({
      kind: codeHost.value,
      host,
      clientId: askClientId.value ? clientId.value.trim() : null,
      memoryOnly: memoryOnly.value,
    });
    return;
  }
  await signIn.addToken({
    kind: codeHost.value,
    host,
    token: token.value.trim(),
    memoryOnly: memoryOnly.value,
  });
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
        <CommonDialogTitle>{{ kt('title') }}</CommonDialogTitle>
        <CommonDialogDescription v-if="onForm" data-testid="accounts.signIn.intro">{{
          kt('description')
        }}</CommonDialogDescription>
      </CommonDialogHeader>

      <form
        v-if="step.kind === 'form' || step.kind === 'busy'"
        class="grid gap-3"
        data-testid="accounts.signIn.form"
        @submit.prevent="submit"
      >
        <fieldset class="grid gap-2" :disabled="busy">
          <legend class="mb-1 text-sm font-medium">{{ t('accounts.signIn.hostKind') }}</legend>
          <CommonRadioGroup v-model="hostKind" class="grid grid-cols-2 gap-x-4 gap-y-2">
            <div v-for="choice in HOST_CHOICES" :key="choice" class="flex items-center gap-2">
              <CommonRadioGroupItem
                :id="`accounts-sign-in-${choice}`"
                :value="choice"
                :data-testid="`accounts.signIn.hostKind.${choice}`"
              />
              <CommonLabel :for="`accounts-sign-in-${choice}`">{{
                t(`accounts.signIn.${choice}`)
              }}</CommonLabel>
            </div>
          </CommonRadioGroup>
          <div v-if="custom" class="grid gap-1">
            <CommonLabel for="accounts-sign-in-host">{{ t('accounts.signIn.host') }}</CommonLabel>
            <CommonInput
              id="accounts-sign-in-host"
              v-model="hostText"
              size="form"
              :placeholder="kt('hostPlaceholder')"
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
              {{ kt('hostInvalid') }}
            </p>
          </div>
        </fieldset>

        <div v-if="askClientId" class="grid gap-1">
          <CommonLabel for="accounts-sign-in-client-id">{{ kt('clientId') }}</CommonLabel>
          <CommonInput
            id="accounts-sign-in-client-id"
            v-model="clientId"
            size="form"
            :placeholder="kt('clientIdPlaceholder')"
            autocomplete="off"
            spellcheck="false"
            class="font-mono"
            :disabled="busy"
            :aria-invalid="(attempted && problems.clientId) || undefined"
            data-testid="accounts.signIn.clientId"
          />
          <p class="text-text-2 text-xs">{{ kt('clientIdHint') }}</p>
          <p
            v-if="attempted && problems.clientId"
            class="text-danger text-xs"
            data-testid="accounts.signIn.clientIdError"
          >
            {{ t('accounts.signIn.clientIdInvalid') }}
          </p>
        </div>

        <p
          v-if="mode === 'code' && codeHost === 'gitlab'"
          class="text-text-2 text-xs"
          data-testid="accounts.signIn.scopeNote"
        >
          {{ kt('scopeNote') }}
        </p>

        <div v-if="mode === 'token'" class="grid gap-1">
          <CommonLabel for="accounts-sign-in-token">{{ t('accounts.signIn.token') }}</CommonLabel>
          <CommonInput
            id="accounts-sign-in-token"
            v-model="token"
            size="form"
            type="password"
            autocomplete="off"
            spellcheck="false"
            class="font-mono"
            :disabled="busy"
            :aria-invalid="(attempted && problems.token) || undefined"
            data-testid="accounts.signIn.tokenInput"
          />
          <p class="text-text-2 text-xs">{{ kt('tokenHint') }}</p>
          <div class="text-text-2 grid gap-1 text-xs" data-testid="accounts.signIn.tokenScopes">
            <p class="font-medium">{{ t('accounts.signIn.tokenScopes') }}</p>
            <p v-if="codeHost === 'gitlab'">{{ kt('tokenScope') }}</p>
            <template v-else>
              <ul class="list-disc pl-5">
                <li>{{ t('accounts.signIn.tokenClassic') }}</li>
                <li>{{ t('accounts.signIn.tokenFineGrained') }}</li>
              </ul>
              <p>{{ t('accounts.signIn.tokenNoChecks') }}</p>
            </template>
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

        <p v-if="refused" class="text-danger text-sm" role="alert" data-testid="accounts.signIn.refused">
          {{ refused }}
        </p>
        <div
          v-else-if="tokenRejected && error"
          class="grid gap-1"
          role="alert"
          data-testid="accounts.signIn.tokenRejected"
        >
          <p class="text-danger text-sm">{{ kt('tokenRejected') }}</p>
          <p
            class="text-text-3 font-mono text-xs"
            translate="no"
            data-testid="accounts.signIn.tokenRejected.code"
          >
            {{ error.code }}
          </p>
        </div>
        <ErrorBlock v-else-if="error" :error="error" :title="t('accounts.signIn.startFailed')" />
        <p
          v-if="busy"
          class="text-text-2 flex items-center gap-2 text-sm"
          role="status"
          data-testid="accounts.signIn.busy"
        >
          <CommonSpinner class="size-3.5" />
          {{ mode === 'code' ? kt('starting') : kt('tokenChecking') }}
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
          <CommonButton
            v-else
            type="submit"
            :disabled="busy"
            :disabled-reason="tokenWhy"
            data-testid="accounts.signIn.tokenSubmit"
            >{{ t('accounts.signIn.tokenSubmit') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>

      <DeviceCode
        v-else-if="step.kind === 'code'"
        :flow="step.flow"
        :kt="kt"
        :slow-down="step.slowDown"
        @cancel="close"
      />
      <SignInOutcome v-else :step="step" :kt="kt" @retry="signIn.retry()" @close="close" />
    </CommonDialogContent>
  </CommonDialog>
</template>

<script setup lang="ts">
import type { SslConfig } from '@suite/contracts';
import {
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonRadioCard,
  CommonRadioCardGroup,
} from '@suite/ui-kit';
import { Cloud, KeyRound } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import SecretField from '../components/form/SecretField.vue';
import { useConnectionDraftStore } from '../stores/draft';
import AwsCredentialFields from './AwsCredentialFields.vue';
import CloudSqlFields from './CloudSqlFields.vue';
import FieldError from './FieldError.vue';
import RedshiftFields from './RedshiftFields.vue';
import { awsAuth, blankAuth, sharesAws, signInKinds, tlsForSignIn, type SignInKind } from './rules';
import { useCloudFormStore } from './store';

// "Sign in with" (WP 5.19 plan §3.10): the password, or a short-lived token from AWS IAM or Azure Entra ID, offered
// for the engines the core signs in to that way (rules.ts). A token is sent as the password, so a sign-in hides the
// password field (DriverFields says why) and needs TLS: choosing one moves TLS mode `disable` or `prefer` to `require`,
// or anything below `verify-full` to that for Azure Entra ID, and says so. With an SSM tunnel too, AWS IAM uses the
// tunnel's profile, region and access key (one `cloudSecret` per connection). UI-27 (board NebCloud): the choices are
// pick cards with a small icon and one line each, drawn as the form's other cards (board NebAdd). B10 (2.75.0): Redshift IAM is AWS IAM's for Redshift, and Google
// Cloud SQL IAM runs the Cloud SQL Auth Proxy, which encrypts the way to the instance, so choosing it moves TLS mode
// to `disable` for the plain loopback hop instead.
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const cloud = useCloudFormStore();
const { t } = useI18n();

const kinds = computed(() => signInKinds(store.draft?.engine ?? ''));
const options = computed<(SignInKind | 'password')[]>(() => ['password', ...kinds.value]);
const auth = computed(() => store.draft?.auth ?? null);
const kind = computed<SignInKind | 'password'>(() => auth.value?.kind ?? 'password');
const entra = computed(() => (auth.value?.kind === 'azureEntra' ? auth.value : null));
const shared = computed(() => (store.draft ? sharesAws(store.draft) : false));
const aws = computed(() => awsAuth(auth.value));
/** The TLS mode the last choice moved, while that sign-in stays chosen, and the note's locale key. */
const moved = shallowRef<{ from: SslConfig['mode']; to: SslConfig['mode']; note: string } | null>(null);

function choose(next: string): void {
  const draft = store.draft;
  if (!draft) return;
  moved.value = null;
  cloud.accessKey.auth = false;
  if (next === 'password') {
    draft.auth = null;
    return;
  }
  const chosen = next as SignInKind;
  draft.auth = blankAuth(chosen, draft);
  if (aws.value && shared.value) cloud.accessKey.auth = cloud.accessKey.tunnel;
  const to = tlsForSignIn(chosen, draft.ssl.mode);
  if (to !== null) {
    const note = chosen === 'gcpCloudSqlIam' ? 'tlsMovedByProxy' : 'tlsMoved';
    moved.value = { from: draft.ssl.mode, to, note: `connections.cloud.signIn.${note}` };
    draft.ssl.mode = to;
  }
}

// The note says what this form changed; it goes once the sign-in (choose) or the mode is changed again.
watch(
  () => store.draft?.ssl.mode,
  (mode) => {
    if (moved.value && mode !== moved.value.to) moved.value = null;
  },
);

function setEntra(field: 'tenantId' | 'clientId', value: string | number): void {
  if (entra.value) entra.value[field] = String(value).trim() === '' ? null : String(value).trim();
}
</script>

<template>
  <fieldset v-if="store.draft && kinds.length > 0" class="grid gap-3">
    <legend class="sr-only">{{ t('connections.cloud.signIn.title') }}</legend>
    <div class="grid gap-2">
      <span id="connections-cloud-signIn-kind" class="text-text text-sm font-medium">{{
        t('connections.cloud.signIn.kind')
      }}</span>
      <CommonRadioCardGroup
        :model-value="kind"
        aria-labelledby="connections-cloud-signIn-kind"
        class="grid-cols-1 sm:grid-cols-2"
        data-testid="connections.cloud.signIn.kind"
        @update:model-value="(value) => choose(String(value))"
      >
        <CommonRadioCard
          v-for="option in options"
          :key="option"
          :value="option"
          variant="outline"
          :indicator="false"
          :data-testid="`connections.cloud.signIn.kind.${option}`"
        >
          <template #title>
            <component
              :is="option === 'password' ? KeyRound : Cloud"
              class="text-text-2 size-4 shrink-0"
              aria-hidden="true"
            />
            {{ t(`connections.cloud.signIn.kinds.${option}`) }}
          </template>
          {{ t(`connections.cloud.signIn.help.${option}`) }}
        </CommonRadioCard>
      </CommonRadioCardGroup>
      <FieldError :errors="errors" field="auth" />
    </div>
    <p v-if="moved" class="text-muted-foreground text-xs" data-testid="connections.cloud.signIn.tlsNote">
      {{
        t(moved.note, {
          from: t(`connections.tls.modes.${moved.from}`),
          to: t(`connections.tls.modes.${moved.to}`),
        })
      }}
    </p>
    <FieldError :errors="errors" field="ssl.mode" />
    <CloudSqlFields v-if="kind === 'gcpCloudSqlIam'" :errors="errors" />
    <template v-else-if="aws">
      <RedshiftFields v-if="aws.kind === 'awsRedshiftIam'" :errors="errors" />
      <p v-if="shared" class="text-muted-foreground text-xs" data-testid="connections.cloud.signIn.shared">
        {{ t('connections.cloud.signIn.sharedAws') }}
      </p>
      <AwsCredentialFields v-else owner="auth" base="connections.cloud.signIn" :errors="errors" />
      <p class="text-muted-foreground text-xs" :data-testid="`connections.cloud.explain.${aws.kind}`">
        {{ t(`connections.cloud.explain.${aws.kind}`) }}
      </p>
    </template>
    <template v-else-if="entra">
      <div class="grid gap-1">
        <CommonLabel for="connections-cloud-entra-method">{{
          t('connections.cloud.entra.method')
        }}</CommonLabel>
        <CommonNativeSelect
          id="connections-cloud-entra-method"
          size="form"
          class="w-full"
          :model-value="entra.method"
          data-testid="connections.cloud.entra.method"
          @change="
            (e: Event) =>
              entra && (entra.method = (e.target as HTMLSelectElement).value as 'default' | 'clientSecret')
          "
        >
          <CommonNativeSelectOption value="default">{{
            t('connections.cloud.entra.methods.default')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption value="clientSecret">{{
            t('connections.cloud.entra.methods.clientSecret')
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <FieldError :errors="errors" field="auth.method" />
      </div>
      <template v-if="entra.method === 'clientSecret'">
        <div class="grid grid-cols-2 gap-2">
          <div class="grid gap-1">
            <CommonLabel for="connections-cloud-entra-tenantId">{{
              t('connections.cloud.entra.tenantId')
            }}</CommonLabel>
            <CommonInput
              id="connections-cloud-entra-tenantId"
              size="form"
              :model-value="entra.tenantId ?? ''"
              :aria-invalid="errors['auth.tenantId'] !== undefined || undefined"
              data-testid="connections.cloud.entra.tenantId"
              @update:model-value="(v) => setEntra('tenantId', v)"
            />
            <FieldError :errors="errors" field="auth.tenantId" />
          </div>
          <div class="grid gap-1">
            <CommonLabel for="connections-cloud-entra-clientId">{{
              t('connections.cloud.entra.clientId')
            }}</CommonLabel>
            <CommonInput
              id="connections-cloud-entra-clientId"
              size="form"
              :model-value="entra.clientId ?? ''"
              :aria-invalid="errors['auth.clientId'] !== undefined || undefined"
              data-testid="connections.cloud.entra.clientId"
              @update:model-value="(v) => setEntra('clientId', v)"
            />
            <FieldError :errors="errors" field="auth.clientId" />
          </div>
        </div>
        <div data-testid="connections.cloud.entra.secret">
          <SecretField secret-key="cloudSecret" :label="t('connections.cloud.entra.clientSecret')" />
        </div>
      </template>
      <p class="text-muted-foreground text-xs" data-testid="connections.cloud.explain.azureEntra">
        {{ t('connections.cloud.explain.azureEntra') }}
      </p>
    </template>
  </fieldset>
</template>

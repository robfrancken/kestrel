<script setup lang="ts">
import { CommonCheckbox, CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import SecretField from '../components/form/SecretField.vue';
import { useConnectionDraftStore } from '../stores/draft';
import FieldError from './FieldError.vue';
import { awsAuth, type AwsCredentials, type AwsOwner } from './rules';
import { useCloudFormStore } from './store';

// AWS credentials for an SSM tunnel or AWS IAM sign-in to RDS or Redshift (WP 5.19 plan §3.10, B10): a profile from ~/.aws (suggested from
// `connections.cloud.awsProfiles`) and a region, or "Use an access key instead", which asks for the key id and its
// secret access key. The secret is the connection's one `cloudSecret`, write-only like every secret (SecretField).
const props = defineProps<{ owner: AwsOwner; base: string; errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const cloud = useCloudFormStore();
const ctx = useShell();
const { t } = useI18n();

const aws = computed<AwsCredentials | null>(() => {
  if (props.owner === 'auth') return awsAuth(store.draft?.auth);
  const tunnel = store.draft?.tunnel;
  return tunnel?.kind === 'awsSsm' ? tunnel : null;
});
const keyChosen = computed(() => cloud.accessKey[props.owner]);
const id = (field: string): string => `connections-cloud-${props.owner}-${field}`;
const text = (value: string | number): string | null => (String(value).trim() === '' ? null : String(value));

function set(field: keyof AwsCredentials, value: string | null): void {
  if (aws.value) aws.value[field] = value;
}

/** A key replaces the profile (the core refuses both); without one, the key id goes. */
function chooseKey(on: boolean): void {
  cloud.accessKey[props.owner] = on;
  if (on) set('profile', null);
  else set('accessKeyId', null);
}

onMounted(() => void cloud.needProfiles(ctx.core));
</script>

<template>
  <div v-if="aws" class="grid gap-2">
    <div class="grid grid-cols-2 gap-2">
      <div v-if="!keyChosen" class="grid gap-1">
        <CommonLabel :for="id('profile')">{{ t('connections.cloud.aws.profile') }}</CommonLabel>
        <CommonInput
          :id="id('profile')"
          size="form"
          :list="id('profiles')"
          :model-value="aws.profile ?? ''"
          :placeholder="t('connections.cloud.aws.profilePlaceholder')"
          :aria-invalid="errors[`${owner}.profile`] !== undefined || undefined"
          :data-testid="`${base}.profile`"
          @update:model-value="(v) => set('profile', text(v))"
        />
        <datalist :id="id('profiles')">
          <option v-for="profile in cloud.profiles" :key="profile" :value="profile" />
        </datalist>
        <FieldError :errors="errors" :field="`${owner}.profile`" />
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="id('region')">{{ t('connections.cloud.aws.region') }}</CommonLabel>
        <CommonInput
          :id="id('region')"
          size="form"
          :model-value="aws.region ?? ''"
          :placeholder="t('connections.cloud.aws.regionPlaceholder')"
          :aria-invalid="errors[`${owner}.region`] !== undefined || undefined"
          :data-testid="`${base}.region`"
          @update:model-value="(v) => set('region', text(v))"
        />
        <FieldError :errors="errors" :field="`${owner}.region`" />
      </div>
    </div>
    <div class="flex items-center gap-2">
      <CommonCheckbox
        :id="id('useAccessKey')"
        :model-value="keyChosen"
        :data-testid="`${base}.useAccessKey`"
        @update:model-value="(v) => chooseKey(v === true)"
      />
      <CommonLabel :for="id('useAccessKey')">{{ t('connections.cloud.aws.useAccessKey') }}</CommonLabel>
    </div>
    <template v-if="keyChosen">
      <div class="grid gap-1">
        <CommonLabel :for="id('accessKeyId')">{{ t('connections.cloud.aws.accessKeyId') }}</CommonLabel>
        <CommonInput
          :id="id('accessKeyId')"
          size="form"
          :model-value="aws.accessKeyId ?? ''"
          autocomplete="off"
          :aria-invalid="errors[`${owner}.accessKeyId`] !== undefined || undefined"
          :data-testid="`${base}.accessKeyId`"
          @update:model-value="(v) => set('accessKeyId', text(v))"
        />
        <FieldError :errors="errors" :field="`${owner}.accessKeyId`" />
      </div>
      <div :data-testid="`${base}.secret`">
        <SecretField secret-key="cloudSecret" :label="t('connections.cloud.aws.secretAccessKey')" />
      </div>
    </template>
  </div>
</template>

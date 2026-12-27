<script setup lang="ts">
import { CommonInput, CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionDraftStore } from '../stores/draft';
import FieldError from './FieldError.vue';

// Redshift IAM sign-in (B10, 2.75.0): the provisioned cluster or Serverless workgroup the AWS CLI asks for credentials.
// Redshift names the user to sign in as, so User gives way (rules.ts, fieldsBySignIn); SignInSection shows the AWS
// credentials, as for RDS.
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const { t } = useI18n();

const auth = computed(() => (store.draft?.auth?.kind === 'awsRedshiftIam' ? store.draft.auth : null));
const field = computed(() =>
  auth.value?.target.kind === 'serverless' ? 'auth.target.workgroup' : 'auth.target.clusterId',
);
const name = computed(() => {
  const target = auth.value?.target;
  if (!target) return '';
  return target.kind === 'serverless' ? target.workgroup : target.clusterId;
});

function setKind(kind: string): void {
  if (!auth.value) return;
  auth.value.target =
    kind === 'serverless' ? { kind: 'serverless', workgroup: '' } : { kind: 'cluster', clusterId: '' };
}
function setName(value: string | number): void {
  const target = auth.value?.target;
  const next = String(value).trim();
  if (target?.kind === 'serverless') target.workgroup = next;
  else if (target) target.clusterId = next;
}
</script>

<template>
  <div v-if="auth" class="grid grid-cols-[12rem_1fr] gap-2">
    <div class="grid content-start gap-1">
      <CommonLabel for="connections-cloud-redshift-target">{{
        t('connections.cloud.redshift.target')
      }}</CommonLabel>
      <CommonNativeSelect
        id="connections-cloud-redshift-target"
        size="form"
        class="w-full"
        :model-value="auth.target.kind"
        data-testid="connections.cloud.redshift.target"
        @change="(e: Event) => setKind((e.target as HTMLSelectElement).value)"
      >
        <CommonNativeSelectOption value="cluster">{{
          t('connections.cloud.redshift.targets.cluster')
        }}</CommonNativeSelectOption>
        <CommonNativeSelectOption value="serverless">{{
          t('connections.cloud.redshift.targets.serverless')
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div class="grid gap-1">
      <CommonLabel for="connections-cloud-redshift-name">{{
        t(`connections.cloud.redshift.names.${auth.target.kind}`)
      }}</CommonLabel>
      <CommonInput
        id="connections-cloud-redshift-name"
        size="form"
        :model-value="name"
        :aria-invalid="errors[field] !== undefined || undefined"
        :data-testid="
          auth.target.kind === 'serverless'
            ? 'connections.cloud.redshift.workgroup'
            : 'connections.cloud.redshift.clusterId'
        "
        @update:model-value="setName"
      />
      <FieldError :errors="errors" :field="field" />
    </div>
  </div>
</template>

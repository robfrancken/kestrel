<script setup lang="ts">
import { CommonButton, CommonDialogFooter } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import type { SignInStep } from '../composables/sign-in';

// How a sign-in ended (review design §4.1): signed in, declined on the code host, the code ran out, or the error of a
// failed flow, with Try again for all but the first.
defineProps<{
  step: Extract<SignInStep, { kind: 'done' | 'denied' | 'expired' | 'failed' }>;
  /** The text in the kind of code host's words (signInText). */
  kt: (key: string, params?: Record<string, unknown>) => string;
}>();
const emit = defineEmits<{ retry: []; close: [] }>();
const { t } = useI18n();
</script>

<template>
  <div class="grid gap-3" data-testid="accounts.signIn.outcome">
    <p
      v-if="step.kind === 'done'"
      class="text-success text-sm"
      role="status"
      data-testid="accounts.signIn.done"
    >
      {{
        step.account
          ? t('accounts.signIn.done', { host: step.account.host, login: step.account.login })
          : t('accounts.signIn.doneNoAccount')
      }}
    </p>
    <p
      v-else-if="step.kind === 'denied' || step.kind === 'expired'"
      class="text-sm"
      role="alert"
      :data-testid="`accounts.signIn.${step.kind}`"
    >
      {{ kt(step.kind) }}
    </p>
    <ErrorBlock v-else-if="step.kind === 'failed'" :error="step.error" :title="t('accounts.signIn.failed')" />
    <CommonDialogFooter>
      <CommonButton
        v-if="step.kind !== 'done'"
        variant="outline"
        data-testid="accounts.signIn.retry"
        @click="emit('retry')"
        >{{ t('accounts.signIn.tryAgain') }}</CommonButton
      >
      <CommonButton data-testid="accounts.signIn.close" @click="emit('close')">{{
        t('accounts.signIn.close')
      }}</CommonButton>
    </CommonDialogFooter>
  </div>
</template>

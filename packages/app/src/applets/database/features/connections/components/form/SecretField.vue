<script setup lang="ts">
import type { SecretKey, SecretPolicy } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { X } from '@lucide/vue';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSecretBag } from '#app/applets/database/features/connections/composables/secrets';
import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import { useConnectionsUiStore } from '#app/applets/database/features/connections/stores/ui';

// A write-only secret (WP 1.11 scope item 2, Review Focus 1). A stored value shows only as a "saved" placeholder:
// typing replaces it, the clear button deletes it, and leaving it alone keeps it. What the user types goes to the
// form's secret bag, never into reactive state; the input is uncontrolled. While the pre-connect command's output is
// the password, the database password is disabled and a stored one is kept, unused (database 1.x §7.1). B7: while it
// comes from the site's `.env`, it shows "From .env" and the core reads it there; the user can type one instead. 2.84.0:
// likewise "Password from claude-code" for the password an agent proposed, which the core holds.
const props = defineProps<{ secretKey: SecretKey; label: string }>();
const store = useConnectionDraftStore();
const ui = useConnectionsUiStore();
const bag = useSecretBag();
const { t } = useI18n();

const id = computed(() => `connections-secret-${props.secretKey.replace(':', '-')}`);
const testId = computed(() => `connections.form.secret.${props.secretKey}`);
const status = computed(() => bag.status[props.secretKey]);
const saved = computed(() => store.isStored(props.secretKey) && status.value === undefined);
const policy = computed(() => store.policyOf(props.secretKey));
const fromEnv = computed(() => props.secretKey === 'dbPassword' && store.passwordFromEnv !== null);
const provided = computed(
  () => props.secretKey === 'dbPassword' && (store.passwordFromCommand || fromEnv.value),
);
// Ask every time deletes a stored value on save: said as soon as it's chosen, and the form confirms it on save.
const stored = computed(() => store.isStored(props.secretKey));
const askDeletes = computed(() => policy.value === 'ask' && stored.value && !provided.value);
const placeholder = computed(() =>
  fromEnv.value && !store.passwordFromCommand
    ? store.passwordFromEnv?.kind === 'proposal'
      ? t('connections.proposal.password', { client: ui.form?.fromProposal?.client ?? '' })
      : t('connections.env.password')
    : provided.value
      ? t('connections.preConnect.provided')
      : policy.value === 'ask'
        ? t('connections.secret.asked')
        : status.value === 'typed'
          ? t('connections.secret.entered')
          : status.value === 'cleared'
            ? t('connections.secret.cleared')
            : saved.value
              ? t('connections.secret.saved')
              : '',
);

// While the command provides the password, a pending change to it (typed, or a clear) is dropped: the stored one is
// kept, unused (§7.1).
watch(
  provided,
  (on) => {
    if (on && status.value !== undefined) bag.forget(props.secretKey);
  },
  { immediate: true },
);

function onInput(event: Event): void {
  bag.set(props.secretKey, (event.target as HTMLInputElement).value);
}

function setPolicy(event: Event): void {
  if (!store.draft) return;
  const value = (event.target as HTMLSelectElement).value as SecretPolicy;
  store.draft.secretPolicy = { ...store.draft.secretPolicy, [props.secretKey]: value };
}
</script>

<template>
  <div class="grid content-start gap-1.5">
    <!-- The badge sits in the label's line without making it taller, so the field lines up with its neighbours. -->
    <div class="flex h-3.5 items-center gap-2">
      <CommonLabel :for="id">{{ label }}</CommonLabel>
      <CommonBadge v-if="saved" variant="secondary" :data-testid="`${testId}.saved`">{{
        t('connections.secret.savedBadge')
      }}</CommonBadge>
    </div>
    <div class="flex items-center gap-1.5">
      <CommonInput
        :id="id"
        :key="bag.generation.value"
        size="form"
        type="password"
        autocomplete="new-password"
        class="min-w-0 flex-1"
        :disabled="policy === 'ask' || provided"
        :placeholder="placeholder"
        :data-testid="testId"
        @input="onInput"
      />
      <CommonButton
        v-if="!provided && (saved || status !== undefined)"
        type="button"
        variant="ghost"
        size="icon-sm"
        :aria-label="saved ? t('connections.secret.clear') : t('connections.secret.undo')"
        :title="saved ? t('connections.secret.clear') : t('connections.secret.undo')"
        :data-testid="`${testId}.clear`"
        @click="saved ? bag.clear(secretKey) : bag.forget(secretKey)"
      >
        <X class="size-3.5" />
      </CommonButton>
      <CommonNativeSelect
        size="form"
        :model-value="policy"
        class="w-28 shrink-0"
        :disabled="provided"
        :aria-label="t('connections.secret.policy')"
        :data-testid="`${testId}.policy`"
        @change="setPolicy"
      >
        <CommonNativeSelectOption value="store">{{ t('connections.secret.store') }}</CommonNativeSelectOption>
        <CommonNativeSelectOption value="ask">{{
          stored ? t('connections.secret.askDeletes') : t('connections.secret.ask')
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <CommonButton
      v-if="fromEnv && !store.passwordFromCommand"
      type="button"
      variant="link"
      class="h-auto justify-self-start p-0 text-xs"
      :data-testid="`${testId}.typeInstead`"
      @click="store.passwordFromEnv = null"
      >{{ t('connections.env.typeInstead') }}</CommonButton
    >
    <p v-if="askDeletes" class="text-muted-foreground text-xs" :data-testid="`${testId}.askDeletes`">
      {{ t('connections.secret.askDeletesHelp') }}
    </p>
  </div>
</template>

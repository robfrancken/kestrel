<script setup lang="ts">
import type { TUNNEL_TOKEN_KINDS } from '@suite/contracts';
import { CommonButton, CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSharesStore } from '../stores/shares';

// A tunnel's token (local sites Phase 3 plan §3.4): write-only. The field sends what was typed once and is emptied; the
// core encrypts it and only says whether one is set, so no token is ever shown again, here or anywhere.
const props = defineProps<{ kind: (typeof TUNNEL_TOKEN_KINDS)[number] }>();
const { t } = useI18n();
const store = useSharesStore();
const value = shallowRef('');
const saving = shallowRef(false);
const hasToken = computed(
  () => store.tools?.tools.find((tool) => tool.kind === props.kind)?.hasToken === true,
);
const id = computed(() => `sites-share-token-${props.kind}`);
// Why Save and Delete are off (UI clarity, pass 2), the first reason that holds: their tooltip says so.
const why = computed(() => {
  const busy = saving.value ? t('sites.share.token.why.saving') : undefined;
  return {
    save: busy ?? (value.value.trim() === '' ? t('sites.share.token.why.empty') : undefined),
    clear: busy,
  };
});

/** Runs a token change with Save and Delete off until it ends. */
async function whileSaving(change: () => Promise<void>): Promise<void> {
  saving.value = true;
  try {
    await change();
  } finally {
    saving.value = false;
  }
}

function save(token: string): Promise<void> {
  // Emptied before the call: the typed token is in no field or state once it is sent.
  value.value = '';
  return whileSaving(() => store.saveToken(props.kind, token));
}

/** Asks first: the saved token goes from the secret store (UI clarity audit 2, item 1). */
const remove = (): Promise<void> => whileSaving(() => store.deleteToken(props.kind));
</script>

<template>
  <form class="grid gap-1.5" @submit.prevent="value.trim() !== '' && save(value.trim())">
    <CommonLabel :for="id">{{ t(`sites.share.token.label.${kind}`) }}</CommonLabel>
    <div class="flex items-center gap-2">
      <CommonInput
        :id="id"
        v-model="value"
        size="form"
        type="password"
        autocomplete="off"
        spellcheck="false"
        maxlength="512"
        class="font-mono"
        :placeholder="t(hasToken ? 'sites.share.token.replace' : 'sites.share.token.placeholder')"
        :data-testid="`sites.share.token.${kind}`"
      />
      <CommonButton
        type="submit"
        size="sm"
        variant="outline"
        class="h-auto self-stretch"
        :disabled-reason="why.save"
        :data-testid="`sites.share.token.${kind}.save`"
        >{{ t('sites.share.token.save') }}</CommonButton
      >
      <CommonButton
        v-if="hasToken"
        type="button"
        size="sm"
        variant="ghost"
        :disabled-reason="why.clear"
        :data-testid="`sites.share.token.${kind}.clear`"
        @click="remove()"
        >{{ t('sites.share.token.clear') }}</CommonButton
      >
    </div>
    <p class="text-text-3 text-xs" role="status" :data-testid="`sites.share.token.${kind}.state`">
      {{ t(hasToken ? 'sites.share.token.saved' : 'sites.share.token.none') }}
    </p>
  </form>
</template>

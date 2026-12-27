<script setup lang="ts">
import { CommonButton, CommonCheckbox, CommonLabel, CommonTextarea } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useProvisionStore } from '../stores/provision';

// The keys that may log in as the deploy user (deploy Phase 3 plan §3.1, §3.8): a checklist of the provisioning
// login's `authorized_keys` lines, each key once with its type, fingerprint (the core's) and comment, and keys the
// Server's profile or the user added. A line with options is listed, never offered: copying it without its options
// would widen it. Add a public key checks the pasted line with the contract's own rules first. Public halves only;
// every key and comment renders as text.
const { t } = useI18n();
const provision = useProvisionStore();
/** Why Add is off: nothing pasted yet. */
const pasteOff = computed(() => (provision.paste.trim() === '' ? t('deploy.server.off.paste') : null));
const keys = computed(() => provision.draft?.keys ?? []);
const user = computed(() => provision.draft?.deployUser.trim() ?? '');
const invalid = computed(() => provision.invalid === 'authorizedKeys');
</script>

<template>
  <fieldset class="grid gap-2" :aria-describedby="invalid ? 'deploy-provision-invalid' : undefined">
    <legend class="text-text mb-1.5 text-sm font-medium">
      {{ t('deploy.provision.keys.title', { user }) }}
    </legend>
    <ul class="grid gap-1">
      <li
        v-for="(key, n) in keys"
        :key="`${n}:${key.fingerprint}`"
        class="flex items-start gap-2"
        :data-testid="`deploy.provision.key.${n}.row`"
      >
        <CommonCheckbox
          :id="`deploy-provision-key-${n}`"
          class="mt-0.5"
          :model-value="key.chosen"
          :disabled="key.line === null"
          :data-testid="`deploy.provision.key.${n}`"
          @update:model-value="(on) => (key.chosen = on === true)"
        />
        <CommonLabel :for="`deploy-provision-key-${n}`" class="grid min-w-0 gap-0.5 font-normal">
          <span class="text-text text-sm break-words">{{
            key.comment || t('deploy.provision.keys.noComment')
          }}</span>
          <span class="text-text-3 font-mono text-xs break-all">{{ `${key.type} ${key.fingerprint}` }}</span>
          <span v-if="key.line === null" class="text-text-2 text-xs">{{
            t('deploy.provision.keys.notOffered')
          }}</span>
        </CommonLabel>
      </li>
    </ul>
    <p v-if="keys.length === 0" class="text-text-2 text-sm">{{ t('deploy.provision.keys.none') }}</p>
    <CommonLabel for="deploy-provision-key-paste" class="mt-1">{{
      t('deploy.provision.keys.add')
    }}</CommonLabel>
    <div class="flex items-start gap-2">
      <CommonTextarea
        id="deploy-provision-key-paste"
        v-model="provision.paste"
        size="form"
        class="min-h-14 flex-1 font-mono text-xs"
        rows="2"
        autocomplete="off"
        spellcheck="false"
        :placeholder="t('deploy.provision.keys.placeholder')"
        :aria-invalid="provision.keyIssue ? true : undefined"
        :aria-describedby="provision.keyIssue ? 'deploy-provision-key-error' : 'deploy-provision-key-note'"
        data-testid="deploy.provision.key.paste"
      />
      <CommonButton
        type="button"
        size="sm"
        variant="outline"
        :disabled-reason="pasteOff"
        data-testid="deploy.provision.key.add"
        @click="provision.addKey()"
        >{{ t('deploy.provision.keys.addAction') }}</CommonButton
      >
    </div>
    <p v-if="pasteOff" class="text-text-3 text-xs" data-testid="deploy.provision.key.add.disabledReason">
      {{ pasteOff }}
    </p>
    <p
      v-if="provision.keyIssue"
      id="deploy-provision-key-error"
      class="text-danger text-xs"
      role="alert"
      data-testid="deploy.provision.key.error"
    >
      {{ t(`deploy.provision.keyIssue.${provision.keyIssue}`) }}
    </p>
    <p v-else id="deploy-provision-key-note" class="text-text-3 text-xs">
      {{ t('deploy.provision.keys.note') }}
    </p>
  </fieldset>
</template>

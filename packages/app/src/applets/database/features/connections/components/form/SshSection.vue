<script setup lang="ts">
import { CommonButton, CommonSettingRow, CommonSwitch } from '@suite/ui-kit';
import { Plus } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSecretBag } from '#app/applets/database/features/connections/composables/secrets';
import { MAX_HOPS, useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import SshHopRow from './SshHopRow.vue';

// SSH tunnelling through 1–5 hops (WP 1.11 scope item 2, spec 01 §4.8), turned on from a setting row (UI-4a, board
// NebAdd). Moving or removing a hop moves its typed
// secrets with it; a stored secret whose hop moved is deleted when saving (the core keys secrets by hop index).
// WP 5.19: a connection can't use SSH and a cloud tunnel together, so while a cloud tunnel is set SSH can't be turned
// on, and says why (CloudTunnelSection does the same the other way round).
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const bag = useSecretBag();
const { t } = useI18n();

const hops = computed(() => store.draft?.ssh?.hops ?? []);
const route = computed(() => hops.value.map((h) => h.alias ?? h.host ?? '?').join(' → '));
const cloudTunnel = computed(() => Boolean(store.draft?.tunnel));
// UI clarity: why Add hop is disabled, or null when it isn't.
const addBlocked = computed(() =>
  hops.value.length >= MAX_HOPS ? t('connections.ssh.maxHops', { max: MAX_HOPS }) : null,
);
</script>

<template>
  <fieldset v-if="store.draft" class="grid gap-3">
    <legend class="sr-only">{{ t('connections.ssh.title') }}</legend>
    <div class="border-line-faint border-t">
      <CommonSettingRow
        id="connections-ssh-enabled"
        :label="t('connections.ssh.enabled')"
        :help="t('connections.ssh.help')"
      >
        <template #default="{ id, describedBy }">
          <CommonSwitch
            :id="id"
            :model-value="hops.length > 0"
            :disabled="cloudTunnel && hops.length === 0"
            :aria-describedby="describedBy"
            data-testid="connections.form.ssh.enabled"
            @update:model-value="(on: boolean) => bag.remap(store.setSsh(on))"
          />
        </template>
      </CommonSettingRow>
    </div>
    <p v-if="hops.length > 0" class="text-text-2 text-xs" data-testid="connections.form.ssh.summary">
      {{ t('connections.ssh.summary', { route }) }}
    </p>
    <p
      v-if="cloudTunnel && hops.length === 0"
      class="text-muted-foreground text-xs"
      data-testid="connections.form.ssh.cloudNote"
    >
      {{ t('connections.cloud.tunnel.cloudSet') }}
    </p>
    <datalist id="connections-ssh-aliases">
      <option v-for="host in store.sshHosts" :key="host.alias" :value="host.alias">
        {{ host.hostName ?? '' }}
      </option>
    </datalist>
    <SshHopRow
      v-for="(hop, index) in hops"
      :key="index"
      :hop="hop"
      :index="index"
      :count="hops.length"
      :errors="errors"
      @move="(delta) => bag.remap(store.moveHop(index, delta))"
      @remove="bag.remap(store.removeHop(index))"
    />
    <div v-if="hops.length > 0" class="flex items-center gap-2">
      <CommonButton
        type="button"
        variant="outline"
        :disabled-reason="addBlocked"
        data-testid="connections.form.ssh.add"
        @click="bag.remap(store.addHop())"
      >
        <Plus class="size-3.5" />{{ t('connections.ssh.add') }}
      </CommonButton>
      <p
        v-if="addBlocked"
        class="text-muted-foreground text-xs"
        data-testid="connections.form.ssh.add.reason"
      >
        {{ addBlocked }}
      </p>
    </div>
  </fieldset>
</template>

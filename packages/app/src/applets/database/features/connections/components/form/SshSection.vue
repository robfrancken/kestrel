<script setup lang="ts">
import { serverHops, type Server } from '@suite/contracts';
import {
  CommonButton,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSwitch,
} from '@suite/ui-kit';
import { Plus } from '@lucide/vue';
import { computed, onBeforeUnmount } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSecretBag } from '#app/applets/database/features/connections/composables/secrets';
import { MAX_HOPS, useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import { useShell } from '#app/shell/use-shell';
import SshHopRow from './SshHopRow.vue';

// SSH tunnelling through 1–5 hops (WP 1.11 scope item 2, spec 01 §4.8), turned on from a setting row (UI-4a, board
// NebAdd). Moving or removing a hop moves its typed
// secrets with it; a stored secret whose hop moved is deleted when saving (the core keys secrets by hop index).
// WP 5.19: a connection can't use SSH and a cloud tunnel together, so while a cloud tunnel is set SSH can't be turned
// on, and says why (CloudTunnelSection does the same the other way round).
// 2.55.0 (board NebAdd): the "SSH server" select tunnels through a saved Server instead, or opens the projects
// feature's Server form ("Add a server…", command `projects.newServer`) and picks the Server created there.
defineProps<{ errors: Record<string, string> }>();
const ctx = useShell();
const store = useConnectionDraftStore();
const bag = useSecretBag();
const { t } = useI18n();

/** The select's values besides a Server's id (a UUID, so never one of these). */
const OWN_HOPS = ':hops';
const ADD_SERVER = ':add';

const hops = computed(() => store.draft?.ssh?.hops ?? []);
const serverId = computed(() => store.draft?.sshServerId ?? null);
const server = computed(() => store.servers.find((s) => s.id === serverId.value) ?? null);
/** "bastion-eu → jump-2.eu.internal", once a hop has a name to show ("via ?" said nothing). */
const route = computed(() => {
  const path = server.value ? serverHops(server.value) : hops.value;
  return path.some((h) => Boolean(h.alias) || Boolean(h.host))
    ? path.map((h) => h.alias ?? h.host ?? '?').join(' → ')
    : '';
});
const cloudTunnel = computed(() => Boolean(store.draft?.tunnel));
// Features cooperate through command ids: without the projects feature there's no Server form to open.
const canAddServer = ctx.commands.exists('projects.newServer');
/** "shop-staging (deploy@staging.shop.example.com)", with the port when it isn't 22. */
const serverLabel = (s: Server): string =>
  `${s.name} (${s.user ? `${s.user}@` : ''}${s.host}${s.port === 22 ? '' : `:${s.port}`})`;

// Set by "Add a server…": the next Server created, in this window or another, becomes the route.
let awaitingServer = false;
function choose(event: Event): void {
  const select = event.target as HTMLSelectElement;
  if (select.value === ADD_SERVER) {
    // The choice stays as it was until a Server is created.
    select.value = serverId.value ?? OWN_HOPS;
    awaitingServer = true;
    void ctx.commands.execute('projects.newServer');
    return;
  }
  bag.remap(store.setRoute(select.value === OWN_HOPS ? null : select.value));
}

onBeforeUnmount(
  ctx.core.on('servers.changed', ({ serverId: changed, reason }) => {
    void store.refreshServers(ctx.core).then(() => {
      if (!awaitingServer || reason !== 'created' || !store.sshOn) return;
      awaitingServer = false;
      bag.remap(store.setRoute(changed));
    });
  }),
);
// UI clarity: why Add hop is disabled, or null when it isn't.
const addBlocked = computed(() =>
  hops.value.length >= MAX_HOPS ? t('connections.ssh.maxHops', { max: MAX_HOPS }) : null,
);
</script>

<template>
  <fieldset v-if="store.draft" class="grid gap-3">
    <legend class="sr-only">{{ t('connections.ssh.title') }}</legend>
    <!-- Board NebAdd: one toggle row in the form, the switch and its label, then the server picker at its right once on.
         No fill of its own: it is a row of the form card, as the fields are. -->
    <div class="flex min-h-8 flex-wrap items-center gap-3" data-testid="connections.form.ssh.row">
      <CommonSwitch
        id="connections-ssh-enabled"
        :model-value="store.sshOn"
        :disabled="cloudTunnel && !store.sshOn"
        aria-describedby="connections-ssh-help"
        data-testid="connections.form.ssh.enabled"
        @update:model-value="(on: boolean) => bag.remap(store.setSsh(on))"
      />
      <CommonLabel for="connections-ssh-enabled" class="flex-1 font-medium">{{
        t('connections.ssh.enabled')
      }}</CommonLabel>
      <span id="connections-ssh-help" class="sr-only">{{ t('connections.ssh.help') }}</span>
      <template v-if="store.sshOn">
        <CommonLabel for="connections-ssh-route" class="sr-only">{{
          t('connections.ssh.server')
        }}</CommonLabel>
        <CommonNativeSelect
          id="connections-ssh-route"
          size="form"
          class="w-60"
          :model-value="serverId ?? OWN_HOPS"
          data-testid="connections.form.ssh.route"
          @change="choose"
        >
          <CommonNativeSelectOption v-if="serverId !== null && !server" :value="serverId">{{
            t('connections.ssh.missingServer')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption v-for="s in store.servers" :key="s.id" :value="s.id">{{
            serverLabel(s)
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption :value="OWN_HOPS">{{
            t('connections.ssh.ownHops')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption v-if="canAddServer" :value="ADD_SERVER">{{
            t('connections.ssh.addServer')
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
      </template>
    </div>
    <p v-if="route" class="text-text-2 text-xs" data-testid="connections.form.ssh.summary">
      {{ t('connections.ssh.summary', { route }) }}
    </p>
    <p
      v-if="cloudTunnel && !store.sshOn"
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

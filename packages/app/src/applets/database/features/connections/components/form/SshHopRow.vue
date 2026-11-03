<script setup lang="ts">
import type { SshAuthMethod, SshHop } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { ArrowDown, ArrowUp, Trash2 } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import FileInput from '#app/shared/components/FileInput.vue';
import SecretField from './SecretField.vue';

// One SSH hop (WP 1.11 scope item 2): an ~/.ssh/config alias (its values show as placeholders; anything typed here
// overrides them), host, port, user, auth method, key file, passphrase and password.
const props = defineProps<{ hop: SshHop; index: number; count: number; errors: Record<string, string> }>();
const emit = defineEmits<{ move: [delta: -1 | 1]; remove: [] }>();
const store = useConnectionDraftStore();
const { t } = useI18n();

const AUTH: SshAuthMethod[] = ['auto', 'agent', 'key', 'password', 'keyboardInteractive'];
const config = computed(() => store.sshHosts.find((h) => h.alias === props.hop.alias) ?? null);
const base = computed(() => `connections.form.ssh.${props.index}`);
const id = (field: string): string => `connections-ssh-${props.index}-${field}`;
const text = (value: string | number): string | null => (String(value).trim() === '' ? null : String(value));

function set<K extends keyof SshHop>(key: K, value: SshHop[K]): void {
  const hop = store.draft?.ssh?.hops[props.index];
  if (hop) hop[key] = value;
}
const usesKey = computed(() => props.hop.auth === 'auto' || props.hop.auth === 'key');
const usesPassword = computed(() => props.hop.auth === 'auto' || props.hop.auth === 'password');
// UI clarity: why Move up and Move down are disabled, or null when they aren't.
const upBlocked = computed(() => (props.index === 0 ? t('connections.ssh.firstHop') : null));
const downBlocked = computed(() => (props.index === props.count - 1 ? t('connections.ssh.lastHop') : null));
</script>

<template>
  <fieldset class="grid gap-2 rounded-md border p-3" :data-testid="base">
    <legend class="px-1 text-xs font-medium">{{ t('connections.ssh.hop', { n: index + 1 }) }}</legend>
    <div class="flex justify-end gap-1">
      <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
      <span
        class="inline-flex"
        :title="upBlocked ?? undefined"
        :tabindex="upBlocked ? 0 : undefined"
        :data-testid="`${base}.up.reason`"
      >
        <CommonButton
          type="button"
          variant="ghost"
          size="icon-xs"
          :disabled="upBlocked !== null"
          :aria-label="t('connections.ssh.up')"
          :title="t('connections.ssh.up')"
          :data-testid="`${base}.up`"
          @click="emit('move', -1)"
          ><ArrowUp class="size-3.5"
        /></CommonButton>
      </span>
      <span
        class="inline-flex"
        :title="downBlocked ?? undefined"
        :tabindex="downBlocked ? 0 : undefined"
        :data-testid="`${base}.down.reason`"
      >
        <CommonButton
          type="button"
          variant="ghost"
          size="icon-xs"
          :disabled="downBlocked !== null"
          :aria-label="t('connections.ssh.down')"
          :title="t('connections.ssh.down')"
          :data-testid="`${base}.down`"
          @click="emit('move', 1)"
          ><ArrowDown class="size-3.5"
        /></CommonButton>
      </span>
      <CommonButton
        type="button"
        variant="ghost"
        size="icon-xs"
        :aria-label="t('connections.ssh.remove')"
        :title="t('connections.ssh.remove')"
        :data-testid="`${base}.remove`"
        @click="emit('remove')"
        ><Trash2 class="size-3.5"
      /></CommonButton>
    </div>
    <div class="grid grid-cols-2 gap-2">
      <div class="grid gap-1">
        <CommonLabel :for="id('alias')">{{ t('connections.ssh.alias') }}</CommonLabel>
        <CommonInput
          :id="id('alias')"
          list="connections-ssh-aliases"
          :model-value="hop.alias ?? ''"
          :data-testid="`${base}.alias`"
          @update:model-value="(v) => set('alias', text(v))"
        />
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="id('host')">{{ t('connections.ssh.host') }}</CommonLabel>
        <CommonInput
          :id="id('host')"
          :model-value="hop.host ?? ''"
          :placeholder="config?.hostName ?? ''"
          :aria-invalid="errors[`ssh.${index}.host`] !== undefined || undefined"
          :data-testid="`${base}.host`"
          @update:model-value="(v) => set('host', text(v))"
        />
        <p
          v-if="errors[`ssh.${index}.host`]"
          class="text-destructive text-xs"
          :data-testid="`connections.form.error.ssh.${index}.host`"
        >
          {{ t(errors[`ssh.${index}.host`] ?? '') }}
        </p>
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="id('port')">{{ t('connections.ssh.port') }}</CommonLabel>
        <CommonInput
          :id="id('port')"
          type="number"
          :model-value="hop.port === null || Number.isNaN(hop.port) ? '' : String(hop.port)"
          :placeholder="String(config?.port ?? 22)"
          :data-testid="`${base}.port`"
          @update:model-value="(v) => set('port', text(v) === null ? null : Number(v))"
        />
        <p
          v-if="errors[`ssh.${index}.port`]"
          class="text-destructive text-xs"
          :data-testid="`connections.form.error.ssh.${index}.port`"
        >
          {{ t(errors[`ssh.${index}.port`] ?? '') }}
        </p>
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="id('user')">{{ t('connections.ssh.user') }}</CommonLabel>
        <CommonInput
          :id="id('user')"
          :model-value="hop.user ?? ''"
          :placeholder="config?.user ?? ''"
          :data-testid="`${base}.user`"
          @update:model-value="(v) => set('user', text(v))"
        />
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="id('auth')">{{ t('connections.ssh.auth') }}</CommonLabel>
        <CommonNativeSelect
          :id="id('auth')"
          :model-value="hop.auth"
          class="w-full"
          :data-testid="`${base}.auth`"
          @change="(e: Event) => set('auth', (e.target as HTMLSelectElement).value as SshAuthMethod)"
        >
          <CommonNativeSelectOption v-for="method in AUTH" :key="method" :value="method">{{
            t(`connections.ssh.authMethods.${method}`)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
      </div>
      <div v-if="usesKey" class="grid gap-1">
        <CommonLabel :for="id('keyFile')">{{ t('connections.ssh.keyFile') }}</CommonLabel>
        <FileInput
          :id="id('keyFile')"
          :test-id="`${base}.keyFile`"
          grant="key"
          :model-value="hop.keyFile"
          :placeholder="config?.identityFiles[0] ?? ''"
          @update:model-value="(v) => set('keyFile', v)"
        />
      </div>
    </div>
    <SecretField
      v-if="usesKey"
      :secret-key="`sshPassphrase:${index}`"
      :label="t('connections.ssh.passphrase')"
    />
    <SecretField
      v-if="usesPassword"
      :secret-key="`sshPassword:${index}`"
      :label="t('connections.ssh.password')"
    />
  </fieldset>
</template>

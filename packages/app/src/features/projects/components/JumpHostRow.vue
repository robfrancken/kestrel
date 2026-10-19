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
import { useI18n } from 'vue-i18n';

import FileInput from '#app/shared/components/FileInput.vue';

// One jump host of a Server, laid out like the connection form's SSH hop (copied, not shared: features never import
// each other). Secrets aren't typed here; the core asks for them when it connects.
const props = defineProps<{ hop: SshHop; index: number; count: number; invalid: boolean }>();
const emit = defineEmits<{ update: [hop: SshHop]; move: [delta: -1 | 1]; remove: [] }>();
const { t } = useI18n();

const AUTH: SshAuthMethod[] = ['auto', 'agent', 'key', 'password', 'keyboardInteractive'];
const base = `projects.servers.form.jump.${props.index}`;
const id = (field: string): string => `projects-server-jump-${props.index}-${field}`;
const text = (value: string | number): string | null => (String(value).trim() === '' ? null : String(value));
const set = <K extends keyof SshHop>(key: K, value: SshHop[K]): void =>
  emit('update', { ...props.hop, [key]: value });
</script>

<template>
  <fieldset class="bg-surface-1 border-line grid gap-2 rounded-xl border p-3" :data-testid="base">
    <legend class="px-1 text-xs font-medium">
      {{ t('projects.servers.form.jumpHost', { n: index + 1 }) }}
    </legend>
    <div class="flex justify-end gap-1">
      <CommonButton
        type="button"
        variant="ghost"
        size="icon-xs"
        :disabled="index === 0"
        :aria-label="t('projects.servers.form.up')"
        :data-testid="`${base}.up`"
        @click="emit('move', -1)"
        ><ArrowUp class="size-3.5"
      /></CommonButton>
      <CommonButton
        type="button"
        variant="ghost"
        size="icon-xs"
        :disabled="index === count - 1"
        :aria-label="t('projects.servers.form.down')"
        :data-testid="`${base}.down`"
        @click="emit('move', 1)"
        ><ArrowDown class="size-3.5"
      /></CommonButton>
      <CommonButton
        type="button"
        variant="ghost"
        size="icon-xs"
        :aria-label="t('projects.servers.form.removeJump')"
        :data-testid="`${base}.remove`"
        @click="emit('remove')"
        ><Trash2 class="size-3.5"
      /></CommonButton>
    </div>
    <div class="grid grid-cols-2 gap-2">
      <div class="grid gap-1">
        <CommonLabel :for="id('alias')">{{ t('projects.servers.form.alias') }}</CommonLabel>
        <CommonInput
          :id="id('alias')"
          :model-value="hop.alias ?? ''"
          :data-testid="`${base}.alias`"
          @update:model-value="(v) => set('alias', text(v))"
        />
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="id('host')">{{ t('projects.servers.form.host') }}</CommonLabel>
        <CommonInput
          :id="id('host')"
          :model-value="hop.host ?? ''"
          :data-testid="`${base}.host`"
          @update:model-value="(v) => set('host', text(v))"
        />
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="id('port')">{{ t('projects.servers.form.port') }}</CommonLabel>
        <CommonInput
          :id="id('port')"
          type="number"
          placeholder="22"
          :model-value="hop.port === null ? '' : String(hop.port)"
          :aria-invalid="invalid || undefined"
          :data-testid="`${base}.port`"
          @update:model-value="(v) => set('port', text(v) === null ? null : Number(v))"
        />
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="id('user')">{{ t('projects.servers.form.user') }}</CommonLabel>
        <CommonInput
          :id="id('user')"
          :model-value="hop.user ?? ''"
          :data-testid="`${base}.user`"
          @update:model-value="(v) => set('user', text(v))"
        />
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="id('auth')">{{ t('projects.servers.form.auth') }}</CommonLabel>
        <CommonNativeSelect
          :id="id('auth')"
          :model-value="hop.auth"
          class="w-full"
          :data-testid="`${base}.auth`"
          @change="(e: Event) => set('auth', (e.target as HTMLSelectElement).value as SshAuthMethod)"
        >
          <CommonNativeSelectOption v-for="method in AUTH" :key="method" :value="method">{{
            t(`projects.servers.authMethods.${method}`)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
      </div>
      <div v-if="hop.auth === 'auto' || hop.auth === 'key'" class="grid gap-1">
        <CommonLabel :for="id('keyFile')">{{ t('projects.servers.form.keyPath') }}</CommonLabel>
        <FileInput
          :id="id('keyFile')"
          :test-id="`${base}.keyFile`"
          grant="key"
          :model-value="hop.keyFile"
          @update:model-value="(v) => set('keyFile', v)"
        />
      </div>
    </div>
  </fieldset>
</template>

<script setup lang="ts">
import { SERVICE_KINDS, type ServiceEnvLine, type ServiceKind } from '@suite/contracts';
import { Copy } from '@lucide/vue';
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { copyEnvLines } from '../composables/copy-env';
import { useNativeStore } from '../stores/native';
import { useServicesStore } from '../stores/services';

// Add services (local sites design §8, plan §3.4): MySQL, Postgres, Redis or Mailpit in {brand}'s own compose file,
// outside the repository, with ports on 127.0.0.1 and no passwords. Then the .env lines to use, with Copy: {brand}
// never writes the user's .env. Or the native services instead, shared by every site with no container (plan §3.3).
const open = defineModel<boolean>('open', { required: true });
const { t } = useI18n();
const store = useServicesStore();
const native = useNativeStore();

function useNative(): void {
  open.value = false;
  native.show();
}

const kinds = shallowRef<ServiceKind[]>([]);
const env = shallowRef<ServiceEnvLine[] | null>(null);
watch(open, (now) => {
  if (!now) return;
  kinds.value = [];
  env.value = null;
});

const chosen = (kind: ServiceKind): boolean => kinds.value.includes(kind);
function choose(kind: ServiceKind, on: boolean): void {
  kinds.value = on ? [...kinds.value, kind] : kinds.value.filter((each) => each !== kind);
}

/** In the order the kinds are offered, whichever order they were ticked in. */
const ordered = computed(() => SERVICE_KINDS.filter(chosen));
// Why Add is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const why = computed(() => {
  if (ordered.value.length === 0) return t('sites.services.add.why.none');
  return store.busy ? t('sites.why.busy') : undefined;
});

async function submit(): Promise<void> {
  if (ordered.value.length === 0) return;
  const lines = await store.add([...ordered.value]);
  if (lines !== null) env.value = lines;
}

function copy(): void {
  if (env.value !== null) void copyEnvLines(env.value, 'sites.services.env');
}
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent v-if="open" class="sm:max-w-md" data-testid="sites.services.add.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          t(env === null ? 'sites.services.add.title' : 'sites.services.env.title')
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{
          t(env === null ? 'sites.services.add.description' : 'sites.services.env.description')
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form v-if="env === null" class="grid gap-2" @submit.prevent="submit">
        <div v-for="kind in SERVICE_KINDS" :key="kind" class="flex items-center gap-2">
          <CommonCheckbox
            :id="`sites-services-add-${kind}`"
            :model-value="chosen(kind)"
            :data-testid="`sites.services.add.kind.${kind}`"
            @update:model-value="(on: boolean | 'indeterminate') => choose(kind, on === true)"
          />
          <CommonLabel :for="`sites-services-add-${kind}`">{{
            t(`sites.services.kind.${kind}`)
          }}</CommonLabel>
        </div>
        <div class="border-line flex items-center gap-2 border-t pt-2">
          <p class="text-text-3 min-w-0 flex-1 text-xs">{{ t('sites.services.add.nativeHint') }}</p>
          <CommonButton
            size="sm"
            variant="outline"
            data-testid="sites.services.add.native"
            @click="useNative"
            >{{ t('sites.services.add.native') }}</CommonButton
          >
        </div>
      </form>
      <dl v-else class="bg-surface-2 grid gap-0.5 rounded-md p-3 font-mono text-xs">
        <div
          v-for="line in env"
          :key="line.key"
          class="flex min-w-0"
          :data-testid="`sites.services.env.${line.key}`"
        >
          <dt class="text-text-2 shrink-0">{{ t('sites.services.env.key', { key: line.key }) }}</dt>
          <dd v-if="line.hidden" class="text-text-3 min-w-0 truncate" :title="t('sites.services.env.hidden')">
            {{ t('sites.services.env.masked')
            }}<span class="sr-only">{{ t('sites.services.env.hidden') }}</span>
          </dd>
          <dd v-else class="min-w-0 truncate">{{ line.value }}</dd>
        </div>
      </dl>
      <CommonDialogFooter>
        <template v-if="env === null">
          <CommonButton variant="secondary" data-testid="sites.services.add.cancel" @click="open = false">{{
            t('sites.services.add.cancel')
          }}</CommonButton>
          <CommonButton :disabled-reason="why" data-testid="sites.services.add.submit" @click="submit">{{
            t('sites.services.add.submit')
          }}</CommonButton>
        </template>
        <template v-else>
          <CommonButton variant="outline" data-testid="sites.services.env.copy" @click="copy">
            <Copy class="size-3.5" aria-hidden="true" />
            {{ t('sites.services.env.copy') }}
          </CommonButton>
          <CommonButton data-testid="sites.services.add.done" @click="open = false">{{
            t('sites.services.add.done')
          }}</CommonButton>
        </template>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

<script setup lang="ts">
import { DeployRefSchema } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// The Deploy sheet (deploy applet design §2.1 step 5, §3.10 workflow 10): what to deploy (a branch, tag or SHA,
// pre-filled with the environment's branch or the hand-off's ref) and Deploy, which starts prepare. Prepare changes
// nothing live; the plan and its approval come before anything does. A hand-off only ever opens this sheet.
const { t } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();
const ref = shallowRef('');
const starting = shallowRef(false);
/** Why Start waits: the deploy is starting. Fields to fix say so beside them. */
const startOff = computed(() => (starting.value ? t('deploy.off.sheet') : null));

watch(
  () => ui.sheet,
  (sheet) => {
    if (sheet) ref.value = sheet.ref;
  },
  { immediate: true },
);

const target = computed(() => store.target(ui.sheet?.environmentKey ?? null));
const environment = computed(() => store.environment(ui.sheet?.environmentKey ?? null));
const name = computed(() => environment.value?.name ?? ui.sheet?.environmentKey ?? '');
const trimmed = computed(() => ref.value.trim());
/** Blank is the environment's branch; anything else must be a branch, tag or SHA by git's rules. */
const valid = computed(() => trimmed.value === '' || DeployRefSchema.safeParse(trimmed.value).success);

function close(): void {
  ui.sheet = null;
}

async function start(): Promise<void> {
  const sheet = ui.sheet;
  if (!sheet || !valid.value || starting.value) return;
  starting.value = true;
  const deployId = await store.start(sheet.environmentKey, trimmed.value || undefined);
  starting.value = false;
  if (deployId === undefined) return;
  close();
  ui.openRun(deployId, sheet.environmentKey);
}
</script>

<template>
  <CommonDialog :open="ui.sheet !== null" @update:open="(open: boolean) => !open && close()">
    <CommonDialogContent class="sm:max-w-md" data-testid="deploy.sheet">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('deploy.sheet.title', { environment: name }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{
          t('deploy.sheet.description', { server: target?.server?.name ?? '' })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-1" novalidate @submit.prevent="start">
        <CommonLabel for="deploy-sheet-ref" class="text-text-2 text-xs font-medium">{{
          t('deploy.sheet.ref')
        }}</CommonLabel>
        <CommonInput
          id="deploy-sheet-ref"
          v-model="ref"
          size="form"
          class="font-mono"
          autocomplete="off"
          :placeholder="target?.settings?.branch ?? ''"
          :aria-invalid="valid ? undefined : true"
          :aria-describedby="valid ? undefined : 'deploy-sheet-ref-error'"
          data-testid="deploy.sheet.ref"
        />
        <p
          v-if="!valid"
          id="deploy-sheet-ref-error"
          class="text-danger text-xs"
          data-testid="deploy.sheet.ref.error"
        >
          {{ t('deploy.sheet.invalidRef') }}
        </p>
        <p v-if="startOff" class="text-text-3 text-xs" data-testid="deploy.sheet.start.disabledReason">
          {{ startOff }}
        </p>
        <CommonDialogFooter class="pt-3">
          <CommonButton type="button" variant="secondary" data-testid="deploy.sheet.cancel" @click="close">{{
            t('deploy.sheet.cancel')
          }}</CommonButton>
          <CommonButton
            type="submit"
            :disabled="!valid"
            :disabled-reason="startOff"
            data-testid="deploy.sheet.start"
            >{{ t('deploy.sheet.start') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>

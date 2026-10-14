<script setup lang="ts">
import type { PromptRequest } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '../../../shared/components/EnvironmentBadge.vue';
import { appletLabel } from '../composables/labels';

// Environment protection (suite integration §4.3): the core asks before a risky action in a protected environment.
// The dialog wears the environment's colour; Escape, closing it and Cancel all decline.
defineProps<{ request: Extract<PromptRequest, { kind: 'confirm' }> }>();
const emit = defineEmits<{ answer: [confirmed: boolean] }>();
const { t } = useI18n();
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('answer', false)">
    <CommonDialogContent
      class="border-t-4 sm:max-w-md"
      :style="{ borderTopColor: `var(--env-${request.environment.tag})` }"
      data-testid="projects.confirm"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('projects.confirm.title', { action: request.action }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{
          t('projects.confirm.message', { applet: appletLabel(request.applet, t), target: request.target })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p class="flex items-center gap-2 text-sm" data-testid="projects.confirm.environment">
        <span class="font-medium">{{ request.environment.name }}</span>
        <EnvironmentBadge :environment="request.environment.tag" />
      </p>
      <CommonDialogFooter>
        <CommonButton
          variant="outline"
          data-testid="projects.confirm.cancel"
          @click="emit('answer', false)"
          >{{ t('projects.confirm.cancel') }}</CommonButton
        >
        <CommonButton
          variant="destructive"
          data-testid="projects.confirm.run"
          @click="emit('answer', true)"
          >{{ t('projects.confirm.run') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

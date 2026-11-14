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

// An unknown SSH host key (WP 1.11 scope item 5). A changed key never gets here: the core fails the connection with
// SSH_HOST_KEY_MISMATCH, and the error explains how to remove the old key (Review Focus 2).
defineProps<{ request: Extract<PromptRequest, { kind: 'hostKey' }> }>();
const emit = defineEmits<{ answer: [decision: 'acceptOnce' | 'acceptAndSave' | 'reject'] }>();
const { t } = useI18n();
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('answer', 'reject')">
    <CommonDialogContent class="sm:max-w-lg" data-testid="connections.prompt.hostKey">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('connections.prompt.hostKey.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('connections.prompt.hostKey.firstTime') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt class="text-muted-foreground">{{ t('connections.prompt.hostKey.host') }}</dt>
        <dd translate="no">{{ request.host }}</dd>
        <dt class="text-muted-foreground">{{ t('connections.prompt.hostKey.port') }}</dt>
        <dd>{{ request.port }}</dd>
        <dt class="text-muted-foreground">{{ t('connections.prompt.hostKey.keyType') }}</dt>
        <dd translate="no">{{ request.keyType }}</dd>
        <dt class="text-muted-foreground">{{ t('connections.prompt.hostKey.fingerprint') }}</dt>
        <dd class="font-mono text-xs break-all" translate="no">{{ request.fingerprintSha256 }}</dd>
      </dl>
      <p class="text-muted-foreground text-xs">{{ t('connections.prompt.hostKey.verify') }}</p>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="connections.prompt.hostKey.cancel"
          @click="emit('answer', 'reject')"
          >{{ t('connections.prompt.cancel') }}</CommonButton
        >
        <CommonButton
          variant="outline"
          data-testid="connections.prompt.hostKey.acceptOnce"
          @click="emit('answer', 'acceptOnce')"
          >{{ t('connections.prompt.hostKey.acceptOnce') }}</CommonButton
        >
        <CommonButton
          data-testid="connections.prompt.hostKey.acceptAndSave"
          @click="emit('answer', 'acceptAndSave')"
          >{{ t('connections.prompt.hostKey.acceptAndSave') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

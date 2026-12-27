<script setup lang="ts">
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';

// Import snippets (WP 5.13 plan §2.10, SNIP-2): how many valid snippets the file holds, how many entries it left out,
// and which scope to add them to. The panel adds them, skipping prefixes taken in that scope.
const props = defineProps<{
  found: number;
  /** Entries snippets.readFile skipped as invalid. */
  invalid: number;
  connectionId: string | null;
  connectionName: string;
}>();
const emit = defineEmits<{ confirm: [connectionId: string | null]; cancel: [] }>();
const { t } = useI18n();

const scope = ref<'global' | 'connection'>('global');

function confirm(): void {
  emit('confirm', scope.value === 'connection' ? props.connectionId : null);
}

function onOpenChange(open: boolean): void {
  if (!open) emit('cancel');
}
</script>

<template>
  <CommonDialog :open="true" @update:open="onOpenChange">
    <CommonDialogContent :show-close-button="false" class="sm:max-w-md" data-testid="snippets.import.dialog">
      <form class="flex flex-col gap-3" @submit.prevent="confirm">
        <CommonDialogHeader>
          <CommonDialogTitle>{{ t('snippets.import.title') }}</CommonDialogTitle>
          <CommonDialogDescription>
            {{
              found === 1 ? t('snippets.import.foundOne') : t('snippets.import.foundMany', { count: found })
            }}
            <template v-if="invalid > 0">
              {{
                invalid === 1
                  ? t('snippets.import.invalidOne')
                  : t('snippets.import.invalidMany', { count: invalid })
              }}
            </template>
          </CommonDialogDescription>
        </CommonDialogHeader>
        <div class="flex flex-col gap-1.5">
          <CommonLabel for="snippets-import-scope">{{ t('snippets.import.scope') }}</CommonLabel>
          <CommonNativeSelect
            id="snippets-import-scope"
            v-model="scope"
            size="form"
            class="w-full"
            data-testid="snippets.import.scope"
          >
            <CommonNativeSelectOption value="global">{{
              t('snippets.dialog.scopeGlobal')
            }}</CommonNativeSelectOption>
            <CommonNativeSelectOption value="connection" :disabled="connectionId === null">
              {{ t('snippets.dialog.scopeConnection', { name: connectionName }) }}
            </CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <CommonDialogFooter>
          <CommonButton
            type="button"
            variant="secondary"
            data-testid="snippets.import.cancel"
            @click="emit('cancel')"
          >
            {{ t('snippets.import.cancel') }}
          </CommonButton>
          <CommonButton type="submit" autofocus data-testid="snippets.import.confirm">
            {{ t('snippets.import.confirm') }}
          </CommonButton>
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>

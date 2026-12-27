<script setup lang="ts">
import { CommonButton, CommonInput, CommonSwitch } from '@suite/ui-kit';
import { X } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

// One process of the Recipe tab (local sites design §4.3): its name, its command as one line of tokens, whether it
// takes a port and whether it starts with the site, and Remove. A detected process the file turns off (null) shows as
// such, with Restore.
defineProps<{ processKey: string; removed: boolean; error?: string | undefined }>();
const emit = defineEmits<{ remove: []; restore: [] }>();
const run = defineModel<string>('run', { required: true });
const port = defineModel<boolean>('port', { required: true });
const manual = defineModel<boolean>('manual', { required: true });
const { t } = useI18n();
</script>

<template>
  <li
    v-if="removed"
    class="flex items-center gap-3 py-1.5 text-xs"
    :data-testid="`sites.recipe.process.${processKey}`"
  >
    <span class="text-text-3 w-28 shrink-0 truncate font-mono line-through">{{ processKey }}</span>
    <span class="text-text-3 min-w-0 flex-1">{{ t('sites.recipe.removedProcess') }}</span>
    <CommonButton
      type="button"
      size="sm"
      variant="ghost"
      :data-testid="`sites.recipe.process.${processKey}.restore`"
      @click="emit('restore')"
      >{{ t('sites.recipe.restore') }}</CommonButton
    >
  </li>
  <li v-else class="grid gap-1 py-1.5" :data-testid="`sites.recipe.process.${processKey}`">
    <div class="flex flex-wrap items-center gap-3">
      <label
        :for="`sites-recipe-run-${processKey}`"
        class="text-text w-28 shrink-0 truncate font-mono text-xs font-medium"
        :title="processKey"
        >{{ processKey }}</label
      >
      <CommonInput
        :id="`sites-recipe-run-${processKey}`"
        v-model="run"
        size="form"
        autocomplete="off"
        spellcheck="false"
        class="min-w-48 flex-1 font-mono"
        :aria-invalid="error ? true : undefined"
        :aria-describedby="error ? `sites-recipe-run-${processKey}-error` : undefined"
        :data-testid="`sites.recipe.process.${processKey}.run`"
      />
      <label class="flex items-center gap-1.5 text-xs">
        <CommonSwitch v-model="port" :data-testid="`sites.recipe.process.${processKey}.port`" />
        {{ t('sites.process.takesPort') }}
      </label>
      <label class="flex items-center gap-1.5 text-xs">
        <CommonSwitch
          :model-value="!manual"
          :data-testid="`sites.recipe.process.${processKey}.start`"
          @update:model-value="(auto: boolean) => (manual = !auto)"
        />
        {{ t('sites.recipe.startsWithSite') }}
      </label>
      <CommonButton
        type="button"
        size="icon-sm"
        variant="ghost"
        :aria-label="t('sites.recipe.remove', { key: processKey })"
        :title="t('sites.recipe.remove', { key: processKey })"
        :data-testid="`sites.recipe.process.${processKey}.remove`"
        @click="emit('remove')"
      >
        <X class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </div>
    <p
      v-if="error"
      :id="`sites-recipe-run-${processKey}-error`"
      class="text-danger pl-31 text-xs"
      :data-testid="`sites.recipe.process.${processKey}.run.error`"
    >
      {{ t(error) }}
    </p>
  </li>
</template>

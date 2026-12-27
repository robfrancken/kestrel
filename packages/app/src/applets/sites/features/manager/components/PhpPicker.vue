<script setup lang="ts">
import type { PhpRuntime } from '@suite/contracts';
import { CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

// The PHP a site runs with (local sites design §6.2, §11.1): Automatic (the best match for the site's constraint), or
// one of the detected runtimes with its version and where it was found. A wrapper that runs PHP in a container is
// listed but can't be chosen (D11). A binary picked earlier with the file dialog stays listed.
const props = defineProps<{
  modelValue: string;
  runtimes: readonly PhpRuntime[];
  /** What Automatic picks now, when known. */
  automatic: PhpRuntime | null;
  id: string;
  testId: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const { t } = useI18n();

const label = (runtime: PhpRuntime): string =>
  t('sites.siteSettings.runtime', {
    version: runtime.version,
    source: t(`sites.source.${runtime.source}`),
    binary: runtime.binary,
  });
const picked = computed(() =>
  props.modelValue !== '' && !props.runtimes.some((runtime) => runtime.binary === props.modelValue)
    ? props.modelValue
    : null,
);
</script>

<template>
  <CommonNativeSelect
    :id="id"
    size="form"
    :model-value="modelValue"
    class="w-full"
    :disabled="disabled"
    :data-testid="testId"
    @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value)"
  >
    <CommonNativeSelectOption value="">{{
      automatic
        ? t('sites.siteSettings.automaticWith', { version: automatic.version })
        : t('sites.siteSettings.automatic')
    }}</CommonNativeSelectOption>
    <CommonNativeSelectOption
      v-for="runtime in runtimes"
      :key="runtime.binary"
      :value="runtime.binary"
      :disabled="!runtime.usable"
      >{{
        runtime.usable ? label(runtime) : t('sites.siteSettings.wrapper', { runtime: label(runtime) })
      }}</CommonNativeSelectOption
    >
    <CommonNativeSelectOption v-if="picked" :value="picked">{{ picked }}</CommonNativeSelectOption>
  </CommonNativeSelect>
</template>

<script setup lang="ts">
import { resolveLanguage } from '@suite/contracts';
import { CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { availableLanguages } from '#app/i18n/catalogs';

// general.language (WP 5.22 §3.3): System, naming the language the OS's choice resolves to, then each language this
// build offers by its own name ("Deutsch"), with its name in the current language when that differs. A stored
// language the build doesn't offer (an import, a dev build's choice) shows as System with a note, and stays stored
// until another is picked.
const props = defineProps<{ id: string; testid: string; modelValue: string; invalid?: boolean }>();
const emit = defineEmits<{ update: [value: string] }>();
const { t, locale } = useI18n();
const available = availableLanguages(import.meta.env.DEV);

/** The pseudo-languages (dev and test builds) are named by what they do. */
const PSEUDO_LABELS: Readonly<Record<string, string>> = {
  'en-XA': 'settings.language.pseudoAccented',
  'ar-XB': 'settings.language.pseudoRtl',
};

const nameOf = (tag: string, inLanguage: string): string | undefined => {
  try {
    return new Intl.DisplayNames([inLanguage], { type: 'language' }).of(tag);
  } catch {
    return undefined;
  }
};

const label = (tag: string): string => {
  const pseudo = PSEUDO_LABELS[tag];
  if (pseudo !== undefined) return t(pseudo);
  const own = nameOf(tag, tag) ?? tag;
  const current = nameOf(tag, locale.value);
  return current !== undefined && current !== own ? t('settings.language.both', { own, current }) : own;
};

const selected = computed(
  () => available.find((tag) => tag.toLowerCase() === props.modelValue.toLowerCase()) ?? 'system',
);
const notOffered = computed(() => props.modelValue !== 'system' && selected.value === 'system');
const system = computed(() =>
  t('settings.language.system', {
    language: label(resolveLanguage('system', navigator.languages, available)),
  }),
);
const onChange = (event: Event): void => emit('update', (event.target as HTMLSelectElement).value);
</script>

<template>
  <div class="flex flex-col gap-1">
    <CommonNativeSelect
      :id="id"
      :model-value="selected"
      :aria-invalid="invalid ? 'true' : undefined"
      :aria-describedby="notOffered ? `${id}-not-offered` : undefined"
      :data-testid="testid"
      class="min-w-48"
      @change="onChange"
    >
      <CommonNativeSelectOption value="system" data-testid="settings.language.option.system">{{
        system
      }}</CommonNativeSelectOption>
      <CommonNativeSelectOption
        v-for="tag in available"
        :key="tag"
        :value="tag"
        :data-testid="`settings.language.option.${tag}`"
        >{{ label(tag) }}</CommonNativeSelectOption
      >
    </CommonNativeSelect>
    <p
      v-if="notOffered"
      :id="`${id}-not-offered`"
      class="text-text-2 text-xs"
      data-testid="settings.language.notOffered"
    >
      {{ t('settings.language.notOffered', { tag: modelValue }) }}
    </p>
  </div>
</template>

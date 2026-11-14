<script setup lang="ts">
import { NewBucketNameSchema, type NativeService } from '@suite/contracts';
import { Eraser, Plus, Trash2 } from '@lucide/vue';
import { CommonButton, CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useBucketsStore } from '../stores/buckets';

// A running S3 instance's buckets (B8, WP 13.25), under its row: each one's name and when it was made, with Empty and
// Remove (each asks for the name typed, then the core's destructive rung), and a field to create one (the core's
// execute rung). A name S3 wouldn't take is said before anything is sent.
const props = defineProps<{ service: NativeService }>();
const { t, locale } = useI18n();
const store = useBucketsStore();

const name = shallowRef('');
const buckets = computed(() => store.lists.get(props.service.id) ?? null);
const busy = computed(() => store.busy.has(props.service.id));
const invalid = computed(() => name.value !== '' && !NewBucketNameSchema.safeParse(name.value).success);
const why = computed(() => {
  if (busy.value) return t('sites.native.why.busy');
  if (name.value === '') return t('sites.native.buckets.why.name');
  return invalid.value ? t('sites.native.buckets.invalid') : undefined;
});
const id = (part: string): string => `sites.native.${props.service.id}.buckets.${part}`;

const made = (iso: string | null): string | null =>
  iso === null ? null : new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }).format(new Date(iso));

async function create(): Promise<void> {
  if (why.value !== undefined) return;
  if (await store.create(props.service.id, name.value)) name.value = '';
}

const ask = (bucket: string, remove: boolean): void => {
  store.dropping = { id: props.service.id, name: bucket, remove };
};

onMounted(() => void store.load(props.service.id));
</script>

<template>
  <section class="border-line grid gap-2 border-t pt-2.5" :data-testid="id('section')">
    <h4 class="text-text-2 text-xs font-medium">{{ t('sites.native.buckets.title') }}</h4>
    <p v-if="buckets !== null && buckets.length === 0" class="text-text-3 text-xs" :data-testid="id('empty')">
      {{ t('sites.native.buckets.none') }}
    </p>
    <ul v-if="buckets !== null && buckets.length > 0" class="grid gap-1">
      <li
        v-for="bucket in buckets"
        :key="bucket.name"
        class="flex items-center gap-2"
        :data-testid="id(bucket.name)"
      >
        <span class="text-text min-w-0 flex-1 truncate font-mono text-xs">{{ bucket.name }}</span>
        <span v-if="made(bucket.createdAt)" class="text-text-3 shrink-0 text-xs">{{
          t('sites.native.buckets.made', { date: made(bucket.createdAt) })
        }}</span>
        <CommonButton
          size="icon-sm"
          variant="ghost"
          :disabled-reason="busy ? t('sites.native.why.busy') : undefined"
          :aria-label="t('sites.native.buckets.emptyOf', { name: bucket.name })"
          :title="t('sites.native.buckets.empty')"
          :data-testid="id(`${bucket.name}.empty`)"
          @click="ask(bucket.name, false)"
        >
          <Eraser class="size-3.5" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          size="icon-sm"
          variant="ghost"
          :disabled-reason="busy ? t('sites.native.why.busy') : undefined"
          :aria-label="t('sites.native.buckets.removeOf', { name: bucket.name })"
          :title="t('sites.native.buckets.remove')"
          :data-testid="id(`${bucket.name}.remove`)"
          @click="ask(bucket.name, true)"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
        </CommonButton>
      </li>
    </ul>
    <form class="flex flex-wrap items-end gap-2" @submit.prevent="create">
      <div class="grid min-w-48 flex-1 gap-1">
        <CommonLabel :for="`sites-native-${service.id}-bucket`" class="text-xs">{{
          t('sites.native.buckets.name')
        }}</CommonLabel>
        <CommonInput
          :id="`sites-native-${service.id}-bucket`"
          v-model="name"
          autocomplete="off"
          spellcheck="false"
          maxlength="63"
          class="font-mono"
          :placeholder="t('sites.native.buckets.placeholder')"
          :aria-invalid="invalid || undefined"
          :data-testid="id('name')"
        />
        <p v-if="invalid" class="text-danger text-xs" :data-testid="id('invalid')">
          {{ t('sites.native.buckets.invalid') }}
        </p>
      </div>
      <CommonButton
        size="sm"
        variant="outline"
        type="submit"
        :disabled-reason="why"
        :data-testid="id('create')"
      >
        <Plus class="size-3.5" aria-hidden="true" />
        {{ t('sites.native.buckets.create') }}
      </CommonButton>
    </form>
  </section>
</template>

<script setup lang="ts">
import { Plus, X } from '@lucide/vue';
import {
  CommonButton,
  CommonInput,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

// string record → key/value editor (WP 2.7 item 2). Rows with an empty name aren't saved.
const props = defineProps<{ id: string; testid: string; modelValue: Record<string, string> }>();
const emit = defineEmits<{ update: [value: Record<string, string>] }>();
const { t } = useI18n();
/** Test ids of the rows, next to the control's own. */
const base = props.testid.replace(/\.control$/, '');
const rows = ref<{ name: string; value: string }[]>([]);
watch(
  () => props.modelValue,
  (record) => (rows.value = Object.entries(record).map(([name, value]) => ({ name, value }))),
  { immediate: true },
);

function commit(): void {
  emit(
    'update',
    Object.fromEntries(rows.value.filter((r) => r.name.trim() !== '').map((r) => [r.name.trim(), r.value])),
  );
}

function remove(index: number): void {
  rows.value.splice(index, 1);
  commit();
}
</script>

<template>
  <CommonTooltipProvider :delay-duration="400">
    <div :id="id" class="flex flex-col gap-2" :data-testid="testid">
      <p v-if="rows.length === 0" class="text-text-2 text-xs" :data-testid="`${base}.empty`">
        {{ t('settings.record.empty') }}
      </p>
      <div v-for="(row, index) in rows" :key="index" class="flex items-center gap-2">
        <CommonInput
          v-model="row.name"
          :aria-label="t('settings.record.name')"
          :placeholder="t('settings.record.name')"
          class="w-40"
          :data-testid="`${base}.name.${index}`"
          @input="row.name = ($event.target as HTMLInputElement).value"
          @change="commit"
        />
        <CommonInput
          v-model="row.value"
          :aria-label="t('settings.record.value')"
          :placeholder="t('settings.record.value')"
          class="w-64"
          :data-testid="`${base}.value.${index}`"
          @input="row.value = ($event.target as HTMLInputElement).value"
          @change="commit"
        />
        <CommonTooltip>
          <CommonTooltipTrigger as-child>
            <CommonButton
              variant="ghost"
              size="icon-sm"
              :aria-label="t('settings.record.remove', { name: row.name || index + 1 })"
              :data-testid="`${base}.remove.${index}`"
              @click="remove(index)"
            >
              <X />
            </CommonButton>
          </CommonTooltipTrigger>
          <CommonTooltipContent :data-testid="`${base}.remove.${index}.tooltip`">{{
            t('settings.record.removeTip', { name: row.name || index + 1 })
          }}</CommonTooltipContent>
        </CommonTooltip>
      </div>
      <CommonButton
        variant="outline"
        class="self-start"
        :data-testid="`${base}.add`"
        @click="rows.push({ name: '', value: '' })"
      >
        <Plus />{{ t('settings.record.add') }}
      </CommonButton>
    </div>
  </CommonTooltipProvider>
</template>

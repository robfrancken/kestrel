<script setup lang="ts">
import {
  CommonButton,
  CommonCheckbox,
  CommonLabel,
  CommonPopover,
  CommonPopoverContent,
  CommonPopoverTrigger,
} from '@suite/ui-kit';
import { ICONS } from '#app/shared/icons';
import { useI18n } from 'vue-i18n';

import { useExplorerStore } from '../stores/explorer';

// The schema filter (WP 2.1 item 1): which schemas the tree shows. System schemas are hidden until chosen; the
// choice is kept per connection and database in uiState.
const store = useExplorerStore();
const { t } = useI18n();

function toggle(name: string, on: boolean): void {
  const current = store.visibleSchemaNames.filter((n) => n !== name);
  void store.setVisibleSchemas(on ? [...current, name] : current);
}
</script>

<template>
  <CommonPopover>
    <CommonPopoverTrigger as-child>
      <CommonButton
        variant="ghost"
        size="icon"
        class="size-6"
        :aria-label="t('explorer.schemaFilter.trigger')"
        :title="t('explorer.schemaFilter.trigger')"
        data-testid="explorer.schemaFilter.trigger"
      >
        <component :is="ICONS.filter" class="size-3.5" />
      </CommonButton>
    </CommonPopoverTrigger>
    <CommonPopoverContent class="w-56 p-2" align="end" data-testid="explorer.schemaFilter">
      <p class="text-text-3 text-caption px-1 pb-1 font-semibold tracking-[0.06em] uppercase">
        {{ t('explorer.schemaFilter.title') }}
      </p>
      <div class="flex max-h-72 flex-col gap-1 overflow-y-auto">
        <div v-for="schema in store.schemas" :key="schema.name" class="flex items-center gap-2 px-1 py-0.5">
          <CommonCheckbox
            :id="`explorer-schema-${schema.name}`"
            :model-value="store.visibleSchemaNames.includes(schema.name)"
            :data-testid="`explorer.schemaFilter.item.${schema.name}`"
            @update:model-value="(on) => toggle(schema.name, on === true)"
          />
          <CommonLabel :for="`explorer-schema-${schema.name}`" class="truncate text-sm font-normal">
            {{ schema.name }}
            <span v-if="schema.isSystem" class="text-text-3 text-xs">{{
              t('explorer.schemaFilter.system')
            }}</span>
          </CommonLabel>
        </div>
      </div>
    </CommonPopoverContent>
  </CommonPopover>
</template>

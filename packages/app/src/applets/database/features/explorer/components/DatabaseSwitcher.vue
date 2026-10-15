<script setup lang="ts">
import {
  CommonCommand,
  CommonCommandEmpty,
  CommonCommandGroup,
  CommonCommandInput,
  CommonCommandItem,
  CommonCommandList,
  CommonPopover,
  CommonPopoverContent,
  CommonPopoverTrigger,
} from '@suite/ui-kit';
import { Check } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { useExplorerStore } from '../stores/explorer';

// The database switcher (explorer.switchDatabase, Mod+Shift+K): a CommonCommand popover over schema.databases. The
// default slot is the trigger.
const store = useExplorerStore();
const { t } = useI18n();
</script>

<template>
  <CommonPopover
    :open="store.switcherOpen"
    @update:open="(open: boolean) => (open ? void store.openSwitcher() : (store.switcherOpen = false))"
  >
    <CommonPopoverTrigger as-child>
      <slot />
    </CommonPopoverTrigger>
    <CommonPopoverContent class="w-64 p-0" align="start" data-testid="explorer.switcher">
      <CommonCommand>
        <CommonCommandInput
          :placeholder="t('explorer.switcher.placeholder')"
          data-testid="explorer.switcher.input"
        />
        <CommonCommandList>
          <CommonCommandEmpty>{{ t('explorer.switcher.empty') }}</CommonCommandEmpty>
          <CommonCommandGroup>
            <CommonCommandItem
              v-for="name in store.databases"
              :key="name"
              :value="name"
              :data-testid="`explorer.switcher.item.${name}`"
              @select="void store.switchDatabase(name)"
            >
              <Check class="size-3.5" :class="name === store.database ? '' : 'invisible'" />
              {{ name }}
            </CommonCommandItem>
          </CommonCommandGroup>
        </CommonCommandList>
      </CommonCommand>
    </CommonPopoverContent>
  </CommonPopover>
</template>

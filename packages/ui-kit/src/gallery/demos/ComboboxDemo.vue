<script setup lang="ts">
import { CheckIcon } from '@lucide/vue';

import {
  CommonCombobox,
  CommonComboboxAnchor,
  CommonComboboxCancel,
  CommonComboboxEmpty,
  CommonComboboxGroup,
  CommonComboboxInput,
  CommonComboboxItem,
  CommonComboboxItemIndicator,
  CommonComboboxList,
  CommonComboboxSeparator,
  CommonComboboxTrigger,
  CommonComboboxViewport,
} from '#ui-kit/common';

const engines = ['PostgreSQL', 'MySQL', 'MariaDB', 'SQLite'];
</script>

<template>
  <CommonCombobox>
    <CommonComboboxAnchor class="w-56">
      <CommonComboboxInput placeholder="Pick an engine" />
      <CommonComboboxCancel />
      <CommonComboboxTrigger />
    </CommonComboboxAnchor>
    <CommonComboboxList>
      <CommonComboboxViewport>
        <CommonComboboxEmpty>No engine found.</CommonComboboxEmpty>
        <CommonComboboxGroup>
          <CommonComboboxItem v-for="engine in engines" :key="engine" :value="engine">
            {{ engine }}
            <CommonComboboxItemIndicator><CheckIcon /></CommonComboboxItemIndicator>
          </CommonComboboxItem>
        </CommonComboboxGroup>
        <CommonComboboxSeparator />
      </CommonComboboxViewport>
    </CommonComboboxList>
  </CommonCombobox>
</template>

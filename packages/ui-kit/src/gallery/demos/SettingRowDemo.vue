<script setup lang="ts">
import { CommonSwitch } from '#ui-kit/common';
import { CommonSettingRow } from '#ui-kit/common/setting-row';
</script>

<template>
  <div class="max-w-[680px]">
    <CommonSettingRow
      v-slot="{ id, describedBy }"
      label="Confirm before closing a tab"
      help="Asks when a query tab still has unsaved work."
    >
      <CommonSwitch :id="id" :aria-describedby="describedBy" :default-value="true" />
    </CommonSettingRow>
    <CommonSettingRow v-slot="{ id }" label="Open the last project at start">
      <CommonSwitch :id="id" />
    </CommonSettingRow>
  </div>
</template>

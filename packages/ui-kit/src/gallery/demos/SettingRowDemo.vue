<script setup lang="ts">
import { CommonCheckbox, CommonLabel, CommonSwitch } from '#ui-kit/common';
import { CommonMoreFold } from '#ui-kit/common/more-fold';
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
    <CommonSettingRow
      label="Check for updates"
      help="Looks for a new version now and then, and asks before it restarts."
    >
      <template #default="{ id, describedBy }">
        <CommonSwitch :id="id" :aria-describedby="describedBy" :default-value="true" />
      </template>
      <template #details>
        <CommonMoreFold size="xs" label="Details">
          <p class="text-text-2 text-xs">
            Package-managed installs never check: their package manager updates them.
          </p>
        </CommonMoreFold>
      </template>
    </CommonSettingRow>
    <CommonSettingRow label="Ignore these folders" stacked>
      <template #default="{ labelId }">
        <div role="group" :aria-labelledby="labelId" class="flex flex-wrap gap-x-5 gap-y-2">
          <div v-for="folder in ['vendor', 'node_modules']" :key="folder" class="flex items-center gap-2">
            <CommonCheckbox :id="`demo-${folder}`" />
            <CommonLabel :for="`demo-${folder}`">{{ folder }}</CommonLabel>
          </div>
        </div>
      </template>
      <template #message>
        <p class="text-warning text-xs">Looser than the default.</p>
      </template>
    </CommonSettingRow>
  </div>
</template>

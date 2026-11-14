<script setup lang="ts">
import { CommonInput } from '#ui-kit/common';
import { CommonMoreFold } from '#ui-kit/common/more-fold';
import { CommonSettingRow } from '#ui-kit/common/setting-row';
</script>

<template>
  <CommonMoreFold
    class="max-w-[680px]"
    label="More: SSH keep-alive, sessions per connection"
    data-testid="gallery.moreFold"
  >
    <CommonSettingRow
      v-slot="{ id, describedBy }"
      label="SSH keep-alive"
      help="Seconds between keep-alive packets."
    >
      <CommonInput :id="id" :aria-describedby="describedBy" class="w-24" default-value="30" />
    </CommonSettingRow>
    <CommonSettingRow v-slot="{ id }" label="Sessions per connection">
      <CommonInput :id="id" class="w-24" default-value="4" />
    </CommonSettingRow>
  </CommonMoreFold>
</template>

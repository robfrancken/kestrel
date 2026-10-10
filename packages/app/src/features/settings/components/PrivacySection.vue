<script setup lang="ts">
import SettingRow from './controls/SettingRow.vue';

// Privacy and diagnostics (WP 2.7 item 3). Completed in a later task of WP 2.7.
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="settings.privacy">
    <SettingRow setting-key="privacy.logLevel" />
  </div>
</template>

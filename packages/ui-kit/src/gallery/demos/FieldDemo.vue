<script setup lang="ts">
import {
  CommonField,
  CommonFieldContent,
  CommonFieldDescription,
  CommonFieldError,
  CommonFieldGroup,
  CommonFieldLabel,
  CommonFieldLegend,
  CommonFieldSeparator,
  CommonFieldSet,
  CommonFieldTitle,
  CommonInput,
  CommonSwitch,
} from '#ui-kit/common';
</script>

<template>
  <CommonFieldSet class="w-96">
    <CommonFieldLegend>Connection</CommonFieldLegend>
    <CommonFieldGroup>
      <CommonField>
        <CommonFieldLabel for="gallery-host">Host</CommonFieldLabel>
        <CommonInput id="gallery-host" placeholder="db.example.com" />
        <CommonFieldDescription>Name or IP address of the server.</CommonFieldDescription>
        <CommonFieldError :errors="[{ message: 'Host is required.' }]" />
      </CommonField>
      <CommonFieldSeparator />
      <CommonField orientation="horizontal">
        <CommonSwitch id="gallery-tls" />
        <CommonFieldContent>
          <CommonFieldTitle>Require TLS</CommonFieldTitle>
          <CommonFieldDescription>Refuse unencrypted connections.</CommonFieldDescription>
        </CommonFieldContent>
      </CommonField>
    </CommonFieldGroup>
  </CommonFieldSet>
</template>

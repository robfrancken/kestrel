<script setup lang="ts">
import {
  CommonForm,
  CommonFormControl,
  CommonFormDescription,
  CommonFormField,
  CommonFormFieldArray,
  CommonFormItem,
  CommonFormLabel,
  CommonFormMessage,
  CommonInput,
} from '#ui-kit/common';
</script>

<template>
  <CommonForm class="w-80">
    <CommonFormField v-slot="{ componentField }" name="name">
      <CommonFormItem>
        <CommonFormLabel>Connection name</CommonFormLabel>
        <CommonFormControl><CommonInput placeholder="prod-eu" v-bind="componentField" /></CommonFormControl>
        <CommonFormDescription>Shown in the sidebar and window title.</CommonFormDescription>
        <CommonFormMessage />
      </CommonFormItem>
    </CommonFormField>
    <CommonFormFieldArray name="hops" />
  </CommonForm>
</template>

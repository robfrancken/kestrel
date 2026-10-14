<script setup lang="ts">
import {
  CommonInputOTP,
  CommonInputOTPGroup,
  CommonInputOTPSeparator,
  CommonInputOTPSlot,
} from '#ui-kit/common';
</script>

<template>
  <CommonInputOTP :maxlength="6">
    <CommonInputOTPGroup>
      <CommonInputOTPSlot v-for="index in 3" :key="index" :index="index - 1" />
    </CommonInputOTPGroup>
    <CommonInputOTPSeparator />
    <CommonInputOTPGroup>
      <CommonInputOTPSlot v-for="index in 3" :key="index" :index="index + 2" />
    </CommonInputOTPGroup>
  </CommonInputOTP>
</template>

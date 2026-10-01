<script setup lang="ts">
import {
  CommonPinInput,
  CommonPinInputGroup,
  CommonPinInputSeparator,
  CommonPinInputSlot,
} from '../../common';
</script>

<template>
  <CommonPinInput id="gallery-pin" placeholder="○">
    <CommonPinInputGroup>
      <CommonPinInputSlot v-for="index in 2" :key="index" :index="index - 1" />
    </CommonPinInputGroup>
    <CommonPinInputSeparator />
    <CommonPinInputGroup>
      <CommonPinInputSlot v-for="index in 2" :key="index" :index="index + 1" />
    </CommonPinInputGroup>
  </CommonPinInput>
</template>

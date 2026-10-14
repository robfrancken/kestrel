<script setup lang="ts">
import {
  CommonStepper,
  CommonStepperDescription,
  CommonStepperIndicator,
  CommonStepperItem,
  CommonStepperSeparator,
  CommonStepperTitle,
  CommonStepperTrigger,
} from '#ui-kit/common';

const steps = [
  { step: 1, title: 'File', description: 'Pick a CSV' },
  { step: 2, title: 'Columns', description: 'Map them' },
  { step: 3, title: 'Import', description: 'Review and run' },
];
</script>

<template>
  <CommonStepper :default-value="2" class="flex w-[32rem] gap-2">
    <CommonStepperItem
      v-for="step in steps"
      :key="step.step"
      :step="step.step"
      class="flex flex-1 items-center gap-2"
    >
      <CommonStepperTrigger class="flex items-center gap-2">
        <CommonStepperIndicator>{{ step.step }}</CommonStepperIndicator>
        <div>
          <CommonStepperTitle>{{ step.title }}</CommonStepperTitle>
          <CommonStepperDescription>{{ step.description }}</CommonStepperDescription>
        </div>
      </CommonStepperTrigger>
      <CommonStepperSeparator v-if="step.step < steps.length" class="h-px flex-1 bg-border" />
    </CommonStepperItem>
  </CommonStepper>
</template>

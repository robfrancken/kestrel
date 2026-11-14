<script setup lang="ts">
import { CommonBadge } from '#ui-kit/common';

const environments = ['local', 'development', 'testing', 'staging', 'production'] as const;
const tones = ['success', 'danger', 'warning', 'info', 'neutral'] as const;
</script>

<template>
  <div class="flex flex-wrap gap-2">
    <CommonBadge>Default</CommonBadge>
    <CommonBadge variant="secondary">Secondary</CommonBadge>
    <CommonBadge variant="outline">Outline</CommonBadge>
    <CommonBadge variant="destructive">Destructive</CommonBadge>
    <CommonBadge v-for="env in environments" :key="env" :class="`bg-env-${env} text-env-${env}-foreground`">{{
      env
    }}</CommonBadge>
    <CommonBadge v-for="tone in tones" :key="tone" :tone="tone">{{ tone }}</CommonBadge>
    <CommonBadge tone="neutral" :dot="false">3 environments</CommonBadge>
  </div>
</template>

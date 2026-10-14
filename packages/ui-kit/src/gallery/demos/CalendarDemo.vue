<script setup lang="ts">
import { CalendarDate, type DateValue } from '@internationalized/date';
import { shallowRef } from 'vue';

import { CommonCalendar } from '#ui-kit/common';

const date = shallowRef<DateValue>(new CalendarDate(2026, 9, 30));
</script>

<template>
  <CommonCalendar v-model="date" class="rounded-md border" />
</template>

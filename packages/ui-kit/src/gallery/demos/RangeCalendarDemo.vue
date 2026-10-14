<script setup lang="ts">
import { CalendarDate } from '@internationalized/date';
import type { DateRange } from 'reka-ui';
import { shallowRef } from 'vue';

import { CommonRangeCalendar } from '#ui-kit/common';

const range = shallowRef<DateRange>({
  start: new CalendarDate(2026, 9, 28),
  end: new CalendarDate(2026, 10, 2),
});
</script>

<template>
  <CommonRangeCalendar v-model="range" class="rounded-md border" />
</template>

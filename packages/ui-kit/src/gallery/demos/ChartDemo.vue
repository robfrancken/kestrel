<script setup lang="ts">
import { VisAxis, VisLine, VisXYContainer } from '@unovis/vue';

import {
  CommonChartContainer,
  CommonChartCrosshair,
  CommonChartLegendContent,
  CommonChartTooltip,
  CommonChartTooltipContent,
  commonComponentToString,
  type CommonChartConfig,
} from '#ui-kit/common';

interface Point {
  second: number;
  rows: number;
}
const config = { rows: { label: 'Rows fetched', color: 'var(--chart-1)' } } satisfies CommonChartConfig;
const data: Point[] = [1, 2, 3, 4, 5].map((second) => ({ second, rows: second * second * 1000 }));
const tooltip = commonComponentToString(config, CommonChartTooltipContent);
</script>

<template>
  <CommonChartContainer :config="config" class="h-40 w-96">
    <VisXYContainer :data="data">
      <VisLine :x="(d: Point) => d.second" :y="(d: Point) => d.rows" color="var(--color-rows)" />
      <VisAxis type="x" />
      <VisAxis type="y" />
      <CommonChartTooltip />
      <CommonChartCrosshair :template="tooltip" color="var(--color-rows)" />
    </VisXYContainer>
    <CommonChartLegendContent />
  </CommonChartContainer>
</template>

<script setup lang="ts">
import type { ManagedDrift } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import type { Tone } from '../composables/view';

// A managed file's drift (plan §3.2, DEPLOY-23), in words and colour: a hand edit or a file someone else wrote needs a
// look before anything overwrites it; an out-of-date or missing file only needs Review changes.
defineProps<{ drift: ManagedDrift }>();
const { t } = useI18n();

const TONES: Readonly<Record<ManagedDrift, Tone>> = {
  none: 'success',
  handEdited: 'warning',
  outOfDate: 'warning',
  missing: 'neutral',
  foreign: 'danger',
};
</script>

<template>
  <StatusPill :tone="TONES[drift]" :label="t(`deploy.changes.drift.${drift}`)" />
</template>

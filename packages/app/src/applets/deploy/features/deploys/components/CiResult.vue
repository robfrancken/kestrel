<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { CiOutcome } from '../composables/ci';

// What an applied push-to-deploy plan did (deploy Phase 4 plan §3.6; Q11, #411's review): the key on main's clipboard
// for 60 seconds, by its fingerprint and the CI secret it goes in, never the key itself; a key the clipboard didn't
// take, which only a rotate replaces, since nothing keeps it; or a revoked key.
defineProps<{ outcome: CiOutcome; fingerprint: string | null; variable: string }>();
const emit = defineEmits<{ rotate: [] }>();
const { t } = useI18n();
</script>

<template>
  <section
    class="border-line grid gap-2 rounded-[var(--suite-radius-card)] border px-3 py-2.5 text-xs"
    :class="outcome === 'notCopied' ? 'bg-warning-soft' : 'bg-surface-1'"
    role="status"
    data-testid="deploy.ci.result"
  >
    <p class="text-text">
      {{ t(`deploy.ci.result.${outcome}`, { variable, fingerprint: fingerprint ?? '' }) }}
    </p>
    <CommonButton
      v-if="outcome === 'notCopied'"
      size="sm"
      class="justify-self-start"
      data-testid="deploy.ci.result.rotate"
      @click="emit('rotate')"
      >{{ t('deploy.ci.rotate') }}</CommonButton
    >
  </section>
</template>

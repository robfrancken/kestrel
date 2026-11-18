<script setup lang="ts">
import { defineAsyncComponent } from 'vue';

import { useApprovalStore } from '../stores/approval';

// The approval view, next to the app (a shell overlay): `review.approvalFor` opens it over whatever is on screen.
const store = useApprovalStore();
const ApprovalDialog = defineAsyncComponent(() => import('./ApprovalDialog.vue'));
</script>

<template>
  <ApprovalDialog v-if="store.request !== null" :key="store.seq" />
</template>

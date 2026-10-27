<script setup lang="ts">
import { defineAsyncComponent } from 'vue';

import { useAccountsStore } from '../stores/accounts';

// The sign-in dialog, next to the app (a shell overlay): it opens in any applet, and over Settings → Accounts.
const store = useAccountsStore();
const SignInDialog = defineAsyncComponent(() => import('./SignInDialog.vue'));
</script>

<template>
  <SignInDialog
    v-if="store.signIn !== null"
    :key="store.signInSeq"
    :host="store.signIn.host"
    :kind="store.signIn.kind"
  />
</template>

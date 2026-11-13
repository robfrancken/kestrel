<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useAccountsStore } from '../stores/accounts';

// The Accounts page's main action, in its header (UI-13, board SetAccounts): it opens the sign-in dialog.
const { t } = useI18n();
const store = useAccountsStore();
</script>

<template>
  <CommonButton size="sm" data-testid="accounts.list.signIn" @click="store.openSignIn()">
    {{ t('accounts.section.signIn') }}
  </CommonButton>
</template>

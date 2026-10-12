<script setup lang="ts">
import BackupDialog from './BackupDialog.vue';
import ExportDialog from './ExportDialog.vue';
import ImportWizard from './import/ImportWizard.vue';
import RestoreDialog from './RestoreDialog.vue';
import RunSqlFileDialog from './RunSqlFileDialog.vue';

// The feature's dialogs, mounted by an empty status bar item: the shell has no other place a feature can put a
// dialog, and transfer always works on an open connection, so the workspace (and its status bar) is showing.
</script>

<template>
  <span class="hidden" data-testid="transfer.overlay" />
  <ExportDialog />
  <ImportWizard />
  <RunSqlFileDialog />
  <BackupDialog />
  <RestoreDialog />
</template>

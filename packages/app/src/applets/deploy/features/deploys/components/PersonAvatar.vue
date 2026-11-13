<script setup lang="ts">
import { CommonAvatar, CommonAvatarFallback } from '@suite/ui-kit';

import { initialsOf } from '../composables/view';

// A person by their initials (UI design pass v2, board OrbEnv): who deployed a release or wrote a commit. The name is
// the commit's or the server's own text: it is the tooltip and what screen readers hear.
defineProps<{ name: string }>();
</script>

<template>
  <CommonAvatar class="size-[22px] shrink-0" :title="name">
    <CommonAvatarFallback class="bg-applet-deploy/15 text-applet-deploy text-[9px] font-semibold">
      <span aria-hidden="true">{{ initialsOf(name) }}</span>
      <span class="sr-only">{{ name }}</span>
    </CommonAvatarFallback>
  </CommonAvatar>
</template>

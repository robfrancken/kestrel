<script setup lang="ts">
import { appletName, brand, type BrandAppletId } from '@suite/brand';
import { withBase } from 'vitepress';

import { APPLET_SECTIONS } from '../applets';
import DocsScreenshot from './DocsScreenshot.vue';

// The home page's list of applets, in brand.json's order: each built one with its name, descriptor and its screenshot,
// linking to its section; the others marked as coming later, without a page.
const applets = (Object.keys(brand.applets) as BrandAppletId[]).map((id) => ({
  id,
  name: appletName(id),
  descriptor: brand.applets[id].descriptor,
  section: APPLET_SECTIONS[id],
}));
</script>

<template>
  <div class="applets">
    <template v-for="applet in applets" :key="applet.id">
      <a v-if="applet.section" class="applet built" :href="withBase(`/${applet.id}/`)">
        <DocsScreenshot
          v-if="applet.section.screenshot"
          :name="applet.section.screenshot"
          :alt="`${applet.name}: ${applet.section.caption}`"
        />
        <span class="name">{{ applet.name }}</span>
        <span class="descriptor">{{ applet.descriptor }}</span>
      </a>
      <div v-else class="applet later">
        <span class="name">{{ applet.name }}</span>
        <span class="descriptor">{{ applet.descriptor }}</span>
        <span class="badge">Coming later</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.applets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 16px;
  margin: 24px 0;
}
.applet {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
  color: inherit;
  text-decoration: none;
}
.applet.built:hover {
  border-color: var(--vp-c-brand-1);
}
.applet :deep(.screenshot) {
  margin: 0 0 12px;
}
.name {
  font-size: 18px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}
.descriptor {
  color: var(--vp-c-text-2);
}
.later {
  justify-content: center;
}
.badge {
  align-self: flex-start;
  margin-top: 8px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
  font-size: 12px;
  line-height: 22px;
}
</style>

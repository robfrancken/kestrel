import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';

import DocsScreenshot from './DocsScreenshot.vue';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('DocsScreenshot', DocsScreenshot);
  },
} satisfies Theme;

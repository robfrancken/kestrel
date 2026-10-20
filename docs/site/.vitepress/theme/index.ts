import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';

import AppletCards from './AppletCards.vue';
import DocsScreenshot from './DocsScreenshot.vue';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('AppletCards', AppletCards);
    app.component('DocsScreenshot', DocsScreenshot);
  },
} satisfies Theme;

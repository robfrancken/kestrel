import { defineFeature } from '#app/shell/types';
import { aiSection } from './sections/ai';

// Settings → AI (WP 5.16 plan §3.8): a suite-wide feature contributing one settings section.
export default defineFeature({
  id: 'ai-settings',
  settingsSections: [aiSection],
});

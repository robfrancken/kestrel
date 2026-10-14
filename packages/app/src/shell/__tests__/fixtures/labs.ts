import { FlaskConical, ListTree } from '@lucide/vue';

import type { FeatureEntry } from '#app/shell/registry';
import { defineApplet, defineFeature } from '#app/shell/types';

// A test-only second applet, so the switcher, command scoping and per-applet layout can be exercised before
// the code applet exists (suite foundation design §7).

export const labsRuns: string[] = [];

export const labsApplet = defineApplet({ id: 'labs', title: 'labs.title', icon: FlaskConical, order: 2 });

export const labsFeature: FeatureEntry = {
  applet: 'labs',
  feature: defineFeature({
    id: 'labs-bench',
    commands: [
      {
        id: 'labsBench.run',
        title: 'labs.run',
        keybinding: { key: 'Mod+Alt+L' },
        run: () => void labsRuns.push('run'),
      },
      {
        id: 'labsBench.everywhere',
        title: 'labs.everywhere',
        global: true,
        run: () => void labsRuns.push('everywhere'),
      },
    ],
    panels: [
      {
        id: 'labs.tree',
        location: 'sidebar',
        title: 'labs.tree',
        icon: ListTree,
        component: () => import('./FixturePanel.vue'),
      },
    ],
    welcomeView: () => import('./LabsWelcome.vue'),
  }),
};

export const labsCatalog = {
  labs: {
    title: 'Labs',
    run: 'Run the bench',
    everywhere: 'Everywhere',
    tree: 'Labs tree',
    brand: '{brand} Labs',
  },
};

import { suiteError } from '@suite/contracts';
import { FileCode } from '@lucide/vue';

import { defineFeature, type FeatureContext, type HandoffArgs } from '../../shell/types';
import { openInEditor, type EditorPayload } from './composables/editor';
import { useLinkSheet } from './composables/sheet';

// Hand-offs and links (suite principles §5): the link confirmation sheet the shell hands every validated link to, and
// shell.openInEditor. A suite-wide feature: links work in every applet and whatever labs.projects says. See README.md.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
function feature(): FeatureContext {
  if (!shared) throw suiteError('INTERNAL', 'The handoffs feature is not set up');
  return shared;
}

/** Browser mode has no OS to deliver links: `?link=<url>` stands in for one, for dev:web and the browser tests. */
function openLinkFromAddress(ctx: FeatureContext): void {
  if (ctx.platform.isElectron || typeof window === 'undefined') return;
  const link = new URLSearchParams(window.location.search).get('link');
  if (link) void ctx.links.open(link, { external: true }).catch(() => undefined);
}

export default defineFeature({
  id: 'handoffs',
  overlays: [() => import('./components/LinkSheet.vue')],
  commands: [
    {
      // A local path, so never from a link (its catalogue entry has link: false); hand-offs run it with a payload.
      id: 'shell.openInEditor',
      title: 'handoffs.command.openInEditor',
      category: 'handoffs.category',
      icon: FileCode,
      palette: false,
      handoff: { kinds: [] },
      run: (args) => openInEditor(feature(), args as HandoffArgs<EditorPayload>),
    },
  ],
  setup(ctx) {
    shared = ctx;
    ctx.services.register('linkPresenter', useLinkSheet().presenter(ctx));
    openLinkFromAddress(ctx);
    return () => {
      if (shared === ctx) shared = null;
    };
  },
});

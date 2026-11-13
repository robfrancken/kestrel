import { SquareTerminal } from '@lucide/vue';

import type { FeatureContext } from '#app/shell/types';

// Your scratchpads for Search (UI design pass principle 9, UI-19; board ShellPalette): each by name, with its Project
// (none for a global one), so the palette lists this Project's under Go to and the rest under In other projects.
// Choosing one opens it. A Project folder's shared files are the open Project's only, so Search leaves them out.
export function registerSearch(ctx: FeatureContext): () => void {
  return ctx.search.source({
    id: 'code.scratchpads',
    applet: 'code',
    icon: SquareTerminal,
    async items() {
      // The list gives a Project's scratchpads and the global ones, so each Project is asked; a pad shows once.
      const projects = await ctx.core.projects.list().catch(() => []);
      const lists = await Promise.all([
        ctx.core.code.scratchpads.list({}),
        ...projects.map((project) =>
          ctx.core.code.scratchpads.list({ projectId: project.id }).catch(() => null),
        ),
      ]);
      const personal = [
        ...new Map(lists.flatMap((list) => list?.personal ?? []).map((pad) => [pad.id, pad])).values(),
      ];
      return personal.map((pad) => ({
        id: pad.id,
        title: pad.name,
        projectIds: pad.projectId === null ? [] : [pad.projectId],
        open: () =>
          ctx.commands.execute('code.openScratchpad', { ref: { source: 'personal', scratchpadId: pad.id } }),
      }));
    },
  });
}
